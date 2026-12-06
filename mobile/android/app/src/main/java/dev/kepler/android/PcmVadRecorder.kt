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
 * Records 16 kHz / 16-bit mono PCM with voice-activity detection.
 * Stops on trailing silence, a tap ([until]) or a hard cap, whichever comes first.
 * Writes a self-contained WAV file.
 */
class PcmVadRecorder(
    private val context: Context,
    // True once the owner tapped the mic: what was said so far goes out.
    private val until: () -> Boolean = { false },
    // Raw int16 RMS per 20 ms frame — feeds the avatar's listening level.
    private val onRms: ((Float) -> Unit)? = null,
) {

    companion object {
        private const val TAG = "PcmVadRecorder"
        const val SAMPLE_RATE = 16000
        const val FRAME_SAMPLES = 320           // 20 ms frames
        const val RMS_SPEECH_THRESHOLD = 400f   // int16 RMS — tune to environment
        const val RMS_SMOOTH_FRAMES = 10        // 200 ms rolling average to ignore micro-dips between syllables
        const val MIN_SPEECH_MS = 500L          // must have spoken this long before silence-stop is allowed
        const val MIN_RECORD_MS = 3000L         // never stop before this (covers short pauses at start)
        // Progressive trailing silence: longer utterance = more thinking-pause tolerance.
        const val TRAILING_SILENCE_SHORT_MS = 2000L   // < 3 s of speech
        const val TRAILING_SILENCE_MID_MS = 2500L     // 3-8 s of speech
        const val TRAILING_SILENCE_LONG_MS = 3500L    // > 8 s of speech
        const val MID_SPEECH_THRESHOLD_MS = 3000L
        const val LONG_SPEECH_THRESHOLD_MS = 8000L
        const val MAX_DURATION_MS = 25_000L     // hard cap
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
        val tmp = ByteArray(FRAME_SAMPLES * 2)

        val t0 = System.currentTimeMillis()
        var speechStartedAt = -1L
        var lastSpeechAt = -1L
        val rmsWindow = ArrayDeque<Float>()
        var maxRmsSeen = 0f

        try {
            while (true) {
                ensureActive()   // a cancelled turn (or a hung-up call) releases the mic at once
                val now = System.currentTimeMillis() - t0
                if (until()) {
                    Log.d(TAG, "tapped after ${now}ms")
                    break
                }
                if (now > MAX_DURATION_MS) {
                    Log.d(TAG, "hit MAX_DURATION (maxRms=${maxRmsSeen.toInt()})")
                    break
                }
                val n = ar.read(frame, 0, frame.size, AudioRecord.READ_BLOCKING)
                if (n < frame.size) continue

                for (i in 0 until FRAME_SAMPLES) {
                    val s = frame[i].toInt()
                    tmp[2 * i] = (s and 0xFF).toByte()
                    tmp[2 * i + 1] = ((s shr 8) and 0xFF).toByte()
                }
                pcm.write(tmp)

                var sum = 0.0
                for (s in frame) {
                    val d = s.toDouble()
                    sum += d * d
                }
                val rms = sqrt(sum / frame.size).toFloat()
                if (rms > maxRmsSeen) maxRmsSeen = rms
                onRms?.invoke(rms)

                rmsWindow.addLast(rms)
                while (rmsWindow.size > RMS_SMOOTH_FRAMES) rmsWindow.removeFirst()
                var sAvg = 0f
                for (v in rmsWindow) sAvg += v
                val smoothedRms = sAvg / rmsWindow.size

                if (smoothedRms > RMS_SPEECH_THRESHOLD) {
                    if (speechStartedAt < 0) speechStartedAt = now
                    lastSpeechAt = now
                } else {
                    if (speechStartedAt < 0 && now > PRE_SPEECH_TIMEOUT_MS) {
                        Log.d(TAG, "no speech within pre-timeout (maxRms=${maxRmsSeen.toInt()})")
                        break
                    }
                    if (speechStartedAt >= 0 && now > MIN_RECORD_MS) {
                        val speechDuration = now - speechStartedAt
                        val trailing = when {
                            speechDuration < MID_SPEECH_THRESHOLD_MS -> TRAILING_SILENCE_SHORT_MS
                            speechDuration < LONG_SPEECH_THRESHOLD_MS -> TRAILING_SILENCE_MID_MS
                            else -> TRAILING_SILENCE_LONG_MS
                        }
                        if (speechDuration > MIN_SPEECH_MS && (now - lastSpeechAt) > trailing) {
                            Log.d(TAG, "trailing silence ${trailing}ms after ${now}ms (speech=${speechDuration}ms, lastSpeech=${lastSpeechAt}ms, maxRms=${maxRmsSeen.toInt()}, smoothRms=${smoothedRms.toInt()})")
                            break
                        }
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
