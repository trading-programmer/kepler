package dev.kepler.android

import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Teaching a wake word the owner's voice (Settings → Wake word → Voice), on the phone: the word said ten times (yes —
 * the windows its model fires on), a minute of the owner talking without it and a minute of the room (no — every third
 * window, and each near miss), then the voice check (WakeVerifier) trained and stored. The settings screen is in front
 * meanwhile; the wake-word listener is stopped for it.
 */
object WakeEnroll {
    private const val TAG = "WakeEnroll"
    const val SAYS = 10
    private const val YES_FLOOR = 0.5f      // a window of the word: its model is this sure
    private const val NEAR_MISS = 0.2f      // a window the model leaned to, said otherwise: always a no
    private const val EVERY = 3             // of the plain windows, every third is a no
    private const val YES_PER_SAY = 4       // the best windows of each time the word is said
    private const val MAX_NO = 1200

    enum class Step { Say, Talk, Room, Training, Done, Failed }

    data class State(
        val word: String,
        val step: Step,
        val says: Int = 0,
        val noes: Int = 0,
        val live: Float = 0f,
        /** Done: the share of the word's windows the new check lets through, and of the others it stops. */
        val passed: Float = 0f,
        val stopped: Float = 0f,
        val error: String? = null,
    )

    private val _state = MutableStateFlow<State?>(null)
    val state: StateFlow<State?> = _state.asStateFlow()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var job: Job? = null
    private var training: Job? = null
    private val yes = mutableListOf<FloatArray>()
    private val no = mutableListOf<FloatArray>()
    // The windows of the saying under way, with their scores; the best go to yes when it ends.
    private val saying = mutableListOf<Pair<Float, FloatArray>>()
    @Volatile private var step = Step.Say

    fun start(ctx: Context, word: String) {
        val app = ctx.applicationContext
        cancel()
        WakeWordService.stop(app)
        yes.clear(); no.clear(); saying.clear()
        step = Step.Say
        _state.value = State(word, Step.Say)
        job = scope.launch { listen(app, word) }
    }

    /** The next step: from the word to talking, from talking to the room, from the room to training. */
    fun next(ctx: Context) {
        val s = _state.value ?: return
        when (s.step) {
            Step.Say -> step = Step.Talk
            Step.Talk -> step = Step.Room
            Step.Room -> { step = Step.Training; train(ctx.applicationContext, s.word) }
            else -> return
        }
        _state.update { it?.copy(step = step) }
    }

    fun cancel() {
        job?.cancel()
        training?.cancel()
        job = null
        training = null
        _state.value = null
    }

    private suspend fun listen(app: Context, word: String) = withContext(Dispatchers.IO) {
        delay(600) // the listener just stopped lets go of the microphone
        val detector = WakeWordDetector(app, listOf(word))
        val size = maxOf(
            AudioRecord.getMinBufferSize(WakeWordDetector.SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT),
            WakeWordDetector.CHUNK_SAMPLES * 4,
        )
        @Suppress("MissingPermission")
        val ar = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, WakeWordDetector.SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, size)
        try {
            check(ar.state == AudioRecord.STATE_INITIALIZED) { "the microphone could not be opened" }
            ar.startRecording()
            val chunk = ShortArray(WakeWordDetector.CHUNK_SAMPLES)
            var n = 0L
            while (isActive && step != Step.Training) {
                if (ar.read(chunk, 0, chunk.size, AudioRecord.READ_BLOCKING) < chunk.size) continue
                val score = detector.process(chunk)[0]
                val window = detector.window() ?: continue
                n++
                when (step) {
                    Step.Say -> {
                        if (score >= YES_FLOOR) saying += score to window
                        else if (saying.isNotEmpty()) {
                            yes += saying.sortedByDescending { it.first }.take(YES_PER_SAY).map { it.second }
                            saying.clear()
                            _state.update { it?.copy(says = it.says + 1) }
                        }
                    }
                    Step.Talk, Step.Room -> if ((score >= NEAR_MISS || n % EVERY == 0L) && no.size < MAX_NO) {
                        no += window
                        _state.update { it?.copy(noes = no.size) }
                    }
                    else -> Unit
                }
                _state.update { it?.copy(live = score) }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "listening failed", e)
            _state.update { it?.copy(step = Step.Failed, error = e.message ?: e.javaClass.simpleName) }
        } finally {
            try { ar.stop() } catch (_: Exception) {}
            ar.release()
            detector.close()
        }
    }

    private fun train(app: Context, word: String) {
        training = scope.launch {
            try {
                job?.join()
                val check = WakeVerifier.train(yes.toList(), no.toList())
                WakeVerifier.save(app, word, check)
                val passed = yes.count { check.passes(it) }.toFloat() / yes.size
                val stopped = no.count { !check.passes(it) }.toFloat() / no.size
                _state.update { it?.copy(step = Step.Done, passed = passed, stopped = stopped, live = 0f) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "training failed", e)
                _state.update { it?.copy(step = Step.Failed, error = e.message ?: e.javaClass.simpleName) }
            }
        }
    }
}
