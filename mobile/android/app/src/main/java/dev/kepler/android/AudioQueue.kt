package dev.kepler.android

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.audiofx.Visualizer
import android.os.Handler
import android.os.Looper
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.sqrt

/**
 * Sequential MP3 playback queue. Enqueue byte arrays (complete MP3s),
 * they play back-to-back, without a gap: the next one is with its player before
 * the one that plays is over. `awaitIdle()` suspends until queue is empty AND
 * nothing is currently playing.
 *
 * `onChunkStart(text, durationMs)` fires when a chunk becomes audible, with
 * the sentence it speaks (none for a further piece of one) and how long that takes. While a chunk plays, its output level is metered
 * through [Visualizer] and published to [LevelMeter].
 */
class AudioQueue(
    private val context: Context,
    private val onChunkStart: ((text: String, durationMs: Int) -> Unit)? = null,
) {

    companion object {
        private const val TAG = "AudioQueue"
        private const val METER_INTERVAL_MS = 33L
        // Waveform RMS below this is treated as "no signal yet" — some OEM
        // builds hand out a Visualizer that only ever reports silence.
        private const val SIGNAL_FLOOR = 0.004f
        private const val STALL_MS = 3000L
    }

    private class Chunk(val bytes: ByteArray, val text: String, val ms: Int)

    /** A chunk with its player, prepared; [over]: it was heard to its end, or could not be. */
    private inner class Ready(val chunk: Chunk) {
        val over = CompletableDeferred<Unit>()
        val mp = MediaPlayer()
        private val tmp = File(context.cacheDir, "q_${System.nanoTime()}.mp3")

        init {
            try {
                tmp.writeBytes(chunk.bytes)
                mp.setAudioAttributes(speech)
                mp.setDataSource(tmp.absolutePath)
                mp.setOnCompletionListener { over.complete(Unit) }
                mp.setOnErrorListener { _, what, extra ->
                    Log.w(TAG, "MediaPlayer error $what/$extra")
                    over.complete(Unit)
                    true
                }
                mp.prepare()
            } catch (e: Exception) {
                letGo()
                throw e
            }
        }

        fun letGo() {
            runCatching { if (mp.isPlaying) mp.pause() } // muted
            Handler(Looper.getMainLooper()).postDelayed({ mp.release() }, SessionSound.DRAIN_MS) // its last sound is still on the way out
            tmp.delete()
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutex = Mutex()
    private val queue = ArrayDeque<Chunk>()
    private var playing: Ready? = null
    private var following: Ready? = null // begins the moment [playing] is over; no longer in the queue
    private var workerJob: Job? = null
    // Whether a worker drains the queue: decided with the queue under the mutex, so a sentence that arrives while the
    // worker finds the queue empty is never left without one (it was: the answer hung on "speaking", 2026-12-06).
    private var draining = false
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
        scope.launch {
            mutex.withLock {
                queue.addLast(Chunk(bytes, text, ms))
                if (!draining) {
                    draining = true
                    workerJob = scope.launch { drainLoop() }
                } else follow()
            }
        }
    }

    /** The next chunk's player joined to the one that plays (under the mutex). */
    private fun follow() {
        val now = playing ?: return
        if (following == null && !muted) following = take()?.also { next -> runCatching { now.mp.setNextMediaPlayer(next.mp) } }
    }

    /** The next chunk that has a player: one that cannot be played is left out (under the mutex). */
    private fun take(): Ready? {
        while (true) {
            val chunk = queue.removeFirstOrNull() ?: return null
            try { return Ready(chunk) } catch (e: Exception) { Log.e(TAG, "setup error", e); adjust(-1) }
        }
    }

    private suspend fun drainLoop() {
        while (true) {
            val next = mutex.withLock {
                val r = if (muted) null else following ?: take()
                following = null
                playing = r
                if (r == null) draining = false else follow()
                r
            } ?: return
            try {
                playOne(next)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "playOne error", e)
            } finally {
                adjust(-1)
            }
        }
    }

    private suspend fun playOne(r: Ready) {
        var meter: Meter? = null
        try {
            val length = r.mp.duration
            meter = attachMeter(r.mp.audioSessionId)
            onChunkStart?.invoke(r.chunk.text, max(length, r.chunk.ms))
            holdFocus()
            r.mp.start() // it plays already when it followed one
            // A player that never says it is done (seen once: the answer stayed on "speaking" for good) is let go a
            // little after the sentence's length, and the next one plays.
            withTimeoutOrNull(length.coerceAtLeast(0) + STALL_MS) { r.over.await() }
                ?: Log.w(TAG, "no completion ${STALL_MS} ms after the sentence's end: let go")
        } finally {
            meter?.release()
            r.letGo()
        }
    }

    /** Quiet for good: the chunk playing stops, the waiting ones are dropped (their sentences returned), later ones refused. */
    suspend fun mute(): List<String> {
        muted = true
        val dropped = mutex.withLock {
            val next = following
            following = null
            next?.let { runCatching { playing?.mp?.setNextMediaPlayer(null) }; it.letGo() }
            (listOfNotNull(next?.chunk) + queue).map { it.text }.also { queue.clear(); draining = false }
        }
        workerJob?.cancel()
        settled()
        dropFocus()
        return dropped
    }

    suspend fun awaitIdle() {
        isIdle.first { it }
    }

    fun release() {
        dropFocus()
        try { scope.cancel() } catch (_: Exception) {}
        queue.clear()
        settled()
    }

    /** Polls one player's waveform ~30x/s and publishes the RMS as the speaking level. */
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
