package dev.kepler.android

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.audiofx.Visualizer
import android.os.Handler
import android.os.Looper
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.sqrt

/**
 * An answer's voice: its pieces (WAV or MP3) in the order they come, one stream of sound ([VoiceLine]). `awaitIdle()`
 * suspends until nothing is left to hear.
 *
 * `onChunkStart(text, durationMs)` fires when a chunk becomes audible, with
 * the sentence it speaks (none for a further piece of one) and how long that takes. While it speaks, its output level is
 * metered through [Visualizer] and published to [LevelMeter].
 */
class AudioQueue(
    context: Context,
    private val onChunkStart: ((text: String, durationMs: Int) -> Unit)? = null,
) {

    companion object {
        private const val TAG = "AudioQueue"
        private const val METER_INTERVAL_MS = 33L
        // Waveform RMS below this is treated as "no signal yet" — some OEM
        // builds hand out a Visualizer that only ever reports silence.
        private const val SIGNAL_FLOOR = 0.004f
    }

    private class Chunk(val text: String, val ms: Int)

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val main = Handler(Looper.getMainLooper())
    // On the main thread, as the voice is:
    private val chunks = ArrayDeque<Chunk>() // not yet over, the first is the one that is heard
    private var line: VoiceLine? = null
    private var meter: Meter? = null
    // Sentences enqueued and not yet over (played, dropped or muted): idle is none left.
    private val count = Any()
    private var pending = 0
    private val _isIdle = MutableStateFlow(true)
    val isIdle: StateFlow<Boolean> = _isIdle

    private fun adjust(by: Int) = synchronized(count) {
        pending = (pending + by).coerceAtLeast(0)
        _isIdle.value = pending == 0
    }

    private fun settled() = synchronized(count) {
        pending = 0
        _isIdle.value = true
    }

    // Adaptive peak across the whole answer: the Visualizer may report the
    // signal pre- or post-volume depending on the device, so normalise.
    @Volatile private var peak = 0.08f
    @Volatile private var muted = false

    // Music on the phone pauses while the answer speaks and plays on after it: transient focus from the first sentence
    // heard to the answer's end (held across the gaps between sentences, so it does not stutter back in between).
    private val audio = context.getSystemService(AudioManager::class.java)
    private val speech = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANT)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    // A listener of its own: without one, every request of the app shares one client and the first to end frees both.
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(speech)
        .setOnAudioFocusChangeListener { }.build()
    @Volatile private var focused = false

    private fun holdFocus() {
        if (focused) return
        focused = true
        audio.requestAudioFocus(focus)
    }

    private fun dropFocus() {
        if (!focused) return
        focused = false
        audio.abandonAudioFocusRequest(focus)
    }

    /** [ms]: how long all of [text] takes, where these bytes are only the first piece of it. */
    fun enqueue(bytes: ByteArray, text: String = "", ms: Int = 0) {
        if (muted) return
        adjust(+1)
        main.post {
            if (muted) return@post
            try {
                val sound = Pcm.of(bytes)
                val voice = line ?: VoiceLine(speech, 1f, ended = ::over).also { line = it }
                voice.add(sound)
                chunks.addLast(Chunk(text, max((sound.samples.size * 1000L / sound.rate).toInt(), ms)))
                if (chunks.size == 1) { holdFocus(); voice.start(); heard() }
            } catch (e: Exception) {
                Log.e(TAG, "a piece that cannot be played", e)
                adjust(-1)
            }
        }
    }

    private fun heard() {
        val chunk = chunks.firstOrNull() ?: return
        if (meter == null) meter = line?.session?.let(::attachMeter)
        onChunkStart?.invoke(chunk.text, chunk.ms)
    }

    private fun over(error: String?) {
        if (error != null) {
            Log.w(TAG, error)
            adjust(-chunks.size)
            chunks.clear()
            return
        }
        chunks.removeFirstOrNull()
        adjust(-1)
        heard()
    }

    /** Quiet for good: the chunk playing stops, the waiting ones are dropped (their sentences returned), later ones refused. */
    suspend fun mute(): List<String> {
        muted = true
        val dropped = withContext(Dispatchers.Main) { chunks.drop(1).map { it.text }.also { quiet() } }
        settled()
        dropFocus()
        return dropped
    }

    suspend fun awaitIdle() {
        isIdle.first { it }
    }

    fun release() {
        muted = true
        dropFocus()
        main.post(::quiet)
        settled()
    }

    private fun quiet() {
        chunks.clear()
        line?.release(SessionSound.DRAIN_MS) // its last sound is still on the way out
        line = null
        meter?.release()
        meter = null
        scope.cancel()
    }

    /** Polls the voice's waveform ~30x/s and publishes the RMS as the speaking level. */
    private inner class Meter(private val visualizer: Visualizer, private val sessionId: Int) {
        private val lock = Any()
        private var released = false
        @Volatile private var heard = false
        private val job = scope.launch {
            val buf = ByteArray(visualizer.captureSize)
            while (isActive) {
                delay(METER_INTERVAL_MS)
                val ok = synchronized(lock) {
                    !released && try { visualizer.getWaveForm(buf) == Visualizer.SUCCESS } catch (_: IllegalStateException) { false }
                }
                if (!ok) continue
                var sum = 0.0
                for (b in buf) {
                    val v = ((b.toInt() and 0xFF) - 128) / 128.0
                    sum += v * v
                }
                val rms = sqrt(sum / buf.size).toFloat()
                if (rms > SIGNAL_FLOOR && !heard) {
                    heard = true
                    Log.i(TAG, "playback level live (session $sessionId, rms=$rms)")
                }
                if (!heard) continue // no real signal (yet) — leave the avatar on its own model
                peak = max(max(rms, peak * 0.985f), 0.05f)
                LevelMeter.publish((rms / peak).coerceIn(0f, 1f).pow(0.8f))
            }
        }

        fun release() {
            job.cancel()
            if (!heard) Log.w(TAG, "Visualizer reported only silence on session $sessionId — modelled envelope used")
            synchronized(lock) {
                released = true
                try { visualizer.release() } catch (_: Exception) {}
            }
        }
    }

    // Null when the device refuses a Visualizer on this session — the avatar
    // then keeps its modelled speech envelope.
    private fun attachMeter(sessionId: Int): Meter? = try {
        val v = Visualizer(sessionId)
        val range = Visualizer.getCaptureSizeRange()
        v.captureSize = 512.coerceIn(range[0], range[1])
        v.enabled = true
        Meter(v, sessionId)
    } catch (e: Exception) {
        Log.w(TAG, "Visualizer unavailable on session $sessionId: ${e.message}")
        null
    }
}
