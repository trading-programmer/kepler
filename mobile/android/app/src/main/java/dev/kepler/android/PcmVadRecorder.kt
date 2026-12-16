package dev.kepler.android

import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.sqrt

/**
 * Records 16 kHz / 16-bit mono PCM until the speaker is done: speech is told by Silero VAD (SpeechDetector), so music or
 * a TV's noise neither starts nor holds a recording. Waits up to [waitMs] for speech to start (a follow-up waits while
 * the owner thinks), keeps a third of a second from before it, then stops on trailing silence, a tap ([until]) or a cap.
 * Writes a self-contained WAV file; null when nobody spoke.
 */
class PcmVadRecorder(
    private val context: Context,
    // True once the owner tapped the mic: what was said so far goes out.
    private val until: () -> Boolean = { false },
    // How long speech may take to start.
    private val waitMs: Long = PRE_SPEECH_TIMEOUT_MS,
    // Raw int16 RMS per frame — feeds the avatar's listening level.
    private val onRms: ((Float) -> Unit)? = null,
) {

    companion object {
        private const val TAG = "PcmVadRecorder"
        const val SAMPLE_RATE = 16000
        const val FRAME_SAMPLES = SpeechDetector.FRAME   // 32 ms frames, the detector's
        private const val SPEECH_ON = 0.5f      // a frame this sure is speech
        private const val SPEECH_HOLD = 0.35f   // once speaking, softer frames still count (word ends, quiet syllables)
        private const val START_FRAMES = 3      // ~100 ms of speech in a row starts it: a click or a cough does not
        private const val PRE_ROLL_FRAMES = 10  // ~320 ms before the start go along (its first syllable)
        const val MIN_SPEECH_MS = 500L          // must have spoken this long before silence-stop is allowed
        const val MIN_RECORD_MS = 3000L         // never stop before this (covers short pauses at start)
        // Progressive trailing silence: longer utterance = more thinking-pause tolerance.
        const val TRAILING_SILENCE_SHORT_MS = 2000L   // < 3 s of speech
        const val TRAILING_SILENCE_MID_MS = 2500L     // 3-8 s of speech
        const val TRAILING_SILENCE_LONG_MS = 3500L    // > 8 s of speech
        const val MID_SPEECH_THRESHOLD_MS = 3000L
        const val LONG_SPEECH_THRESHOLD_MS = 8000L
        const val MAX_DURATION_MS = 25_000L     // hard cap, from the start of speech
        const val PRE_SPEECH_TIMEOUT_MS = 4000L // abort if no speech detected in this window
    }

    @Suppress("MissingPermission")
    suspend fun record(): File? = withContext(Dispatchers.IO) {
        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
        )
        val bufSize = maxOf(minBuf, FRAME_SAMPLES * 8)
        val ar = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            bufSize,
        )
        if (ar.state != AudioRecord.STATE_INITIALIZED) {
            ar.release()
            Log.e(TAG, "AudioRecord init failed")
            return@withContext null
        }
        val speech = SpeechDetector(context)
        // Routing is settled when the recording starts: the headset is picked before that.
        MusicPause.hold(context)
        val mic = HeadsetMic.acquire(context)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) mic.input?.let { ar.setPreferredDevice(it) }
        try {
            ar.startRecording()
        } catch (e: Exception) {
            ar.release()
            mic.release()
            MusicPause.release(context)
            throw e
        }

        val pcm = ByteArrayOutputStream()
        val frame = ShortArray(FRAME_SAMPLES)
        val preRoll = ArrayDeque<ByteArray>()

        val t0 = System.currentTimeMillis()
        var speechStartedAt = -1L
        var lastSpeechAt = -1L
        var inRow = 0

        try {
            while (true) {
                ensureActive()   // a cancelled turn (or a hung-up call) releases the mic at once
                val now = System.currentTimeMillis() - t0
                if (until()) {
                    Log.d(TAG, "tapped after ${now}ms")
                    break
                }
                if (speechStartedAt >= 0 && now - speechStartedAt > MAX_DURATION_MS) {
                    Log.d(TAG, "hit MAX_DURATION")
                    break
                }
                val n = ar.read(frame, 0, frame.size, AudioRecord.READ_BLOCKING)
                if (n < frame.size) continue

                val bytes = ByteArray(FRAME_SAMPLES * 2)
                var sum = 0.0
                for (i in 0 until FRAME_SAMPLES) {
                    val s = frame[i].toInt()
                    bytes[2 * i] = (s and 0xFF).toByte()
                    bytes[2 * i + 1] = ((s shr 8) and 0xFF).toByte()
                    sum += s.toDouble() * s
                }
                onRms?.invoke(sqrt(sum / FRAME_SAMPLES).toFloat())
                val p = speech.probability(frame)

                if (speechStartedAt < 0) {
                    preRoll.addLast(bytes)
                    if (preRoll.size > PRE_ROLL_FRAMES) preRoll.removeFirst()
                    inRow = if (p >= SPEECH_ON) inRow + 1 else 0
                    if (inRow >= START_FRAMES) {
                        speechStartedAt = now
                        lastSpeechAt = now
                        preRoll.forEach { pcm.write(it) }
                        preRoll.clear()
                    } else if (now > waitMs) {
                        Log.d(TAG, "no speech within ${waitMs}ms")
                        break
                    }
                    continue
                }

                pcm.write(bytes)
                if (p >= SPEECH_HOLD) {
                    lastSpeechAt = now
                } else if (now > MIN_RECORD_MS) {
                    val speechDuration = now - speechStartedAt
                    val trailing = when {
                        speechDuration < MID_SPEECH_THRESHOLD_MS -> TRAILING_SILENCE_SHORT_MS
                        speechDuration < LONG_SPEECH_THRESHOLD_MS -> TRAILING_SILENCE_MID_MS
                        else -> TRAILING_SILENCE_LONG_MS
                    }
                    if (speechDuration > MIN_SPEECH_MS && (now - lastSpeechAt) > trailing) {
                        Log.d(TAG, "trailing silence ${trailing}ms after ${now}ms (speech=${speechDuration}ms)")
                        break
                    }
                }
            }
        } finally {
            try { ar.stop() } catch (_: Exception) {}
            ar.release()
            mic.release()
            MusicPause.release(context)
        }

        val data = pcm.toByteArray()
        if (data.isEmpty() || speechStartedAt < 0) return@withContext null

        val file = File(context.cacheDir, "vad_${System.currentTimeMillis()}.wav")
        writeWav(file, data, SAMPLE_RATE, 1, 16)
        file
    }

    private fun writeWav(file: File, pcm: ByteArray, sampleRate: Int, channels: Int, bitsPerSample: Int) {
        val byteRate = sampleRate * channels * bitsPerSample / 8
        val blockAlign = channels * bitsPerSample / 8
        val chunkSize = 36 + pcm.size
        file.outputStream().use { out ->
            out.write("RIFF".toByteArray())
            out.write(leInt(chunkSize))
            out.write("WAVE".toByteArray())
            out.write("fmt ".toByteArray())
            out.write(leInt(16))
            out.write(leShort(1))          // PCM
            out.write(leShort(channels))
            out.write(leInt(sampleRate))
            out.write(leInt(byteRate))
            out.write(leShort(blockAlign))
            out.write(leShort(bitsPerSample))
            out.write("data".toByteArray())
            out.write(leInt(pcm.size))
            out.write(pcm)
        }
    }

    private fun leInt(v: Int) = byteArrayOf(
        (v and 0xFF).toByte(),
        ((v shr 8) and 0xFF).toByte(),
        ((v shr 16) and 0xFF).toByte(),
        ((v shr 24) and 0xFF).toByte(),
    )

    private fun leShort(v: Int) = byteArrayOf(
        (v and 0xFF).toByte(),
        ((v shr 8) and 0xFF).toByte(),
    )
}
