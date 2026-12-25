package dev.kepler.android

import android.annotation.SuppressLint
import android.app.role.RoleManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * The microphone lent to the orbit page (media/host-client.js): mono at [rate] as it comes to [emit], or why it does not —
 * 16 kHz while Kepler itself recognizes what is dictated, 48 kHz for a recording that is to sound well. Only for a page in
 * front; hands-free has its own (SessionVoice).
 */
internal class PageMicrophone(private val ctx: Context, private val rate: Int, private val source: Int, private val emit: (pcm: ByteArray?, error: String?) -> Unit) {
    private val piece = rate / 10 // samples: 100 ms
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var job: Job? = null

    fun open() { close(); job = scope.launch { record() } }
    fun close() { job?.cancel(); job = null }
    val on get() = job != null

    @SuppressLint("MissingPermission") // without it the recorder does not initialize, said below
    private fun CoroutineScope.record() {
        var record: AudioRecord? = null
        try {
            val size = maxOf(AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), piece * 8)
            val r = AudioRecord(source, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, size)
            record = r
            check(r.state == AudioRecord.STATE_INITIALIZED) { ctx.getString(R.string.dictation_no_mic) }
            r.startRecording()
            val chunk = ByteArray(piece * 2)
            while (isActive) {
                val n = r.read(chunk, 0, chunk.size, AudioRecord.READ_BLOCKING)
                if (n < 0) error("the microphone broke off ($n)")
                emit(chunk.copyOf(n), null)
            }
        } catch (e: Exception) {
            if (isActive) emit(null, e.message ?: e.javaClass.simpleName)
        } finally {
            record?.release()
        }
    }
}

/**
 * The orbit page's microphone on this device: Android's own speech recognition, the words as they come (state "live",
 * always the whole text so far), the settled text at the end ("idle") — what the page's chat gets from the PC's
 * dictation in VS Code. Main thread only.
 *
 * Android ends a recognition after a short silence, and Google's recognizer ignores the extras that would lengthen it
 * (half a second's pause would end a dictation). So a dictation here goes on: after each recognition the next, its
 * words added, until its stop — or until nothing new was heard for QUIET_MS.
 */
internal class Dictation(private val ctx: Context, private val emit: (String) -> Unit) {
    private companion object {
        const val QUIET_MS = 30_000L
        const val STOP_MS = 2_000L // a stop the recognizer does not answer (between two recognitions) ends it anyway
        const val RETRIES = 5      // a recognizer busy at a restart: made anew, this many times in a row at most
        const val TAG = "Dictation"
    }
    private val main = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var service: ComponentName? = null
    private var kept = ""      // what the finished recognitions heard
    private var heard = ""     // what the current one heard so far
    private var stopping = false
    private var recording = false
    private var lastWords = 0L
    private var retries = 0
    private val text get() = listOf(kept, heard).filter { it.isNotBlank() }.joinToString(" ")

    private fun say(state: String, text: String? = null, error: String? = null) = emit(buildJsonObject {
        put("state", state)
        if (text != null) put("text", JsonPrimitive(text))
        if (error != null) put("error", JsonPrimitive(error))
    }.toString())

    private val listener = object : RecognitionListener {
        // Once per dictation: the page's chat starts its clock on it.
        override fun onReadyForSpeech(params: Bundle?) { retries = 0; if (!recording) { recording = true; say("recording") } }
        override fun onPartialResults(partial: Bundle?) {
            val p = partial?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull() ?: return
            if (p.isBlank()) return
            heard = p
            lastWords = System.currentTimeMillis()
            say("live", text = text)
        }
        override fun onResults(results: Bundle?) {
            val r = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.takeIf { it.isNotBlank() } ?: heard
            settle(r)
        }
        override fun onError(error: Int) {
            when (error) {
                // Silence: what was heard counts, and the dictation listens on.
                SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> settle(heard)
                // A restart too soon after the last recognition: a new recognizer.
                SpeechRecognizer.ERROR_RECOGNIZER_BUSY, SpeechRecognizer.ERROR_CLIENT ->
                    if (stopping) finish() else if (++retries > RETRIES) finish(ctx.getString(R.string.dictation_busy)) else main.postDelayed({ renew() }, 300)
                SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> finish(ctx.getString(R.string.dictation_no_mic))
                else -> finish(ctx.getString(R.string.dictation_failed, error))
            }
        }
        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onEvent(eventType: Int, params: Bundle?) {}
    }

    private val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        // Honoured by some recognizers only: fewer cuts where it is.
        putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 4_000L)
        putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 4_000L)
    }

    fun start() {
        cancel()
        if (!SpeechRecognizer.isRecognitionAvailable(ctx)) { say("idle", error = ctx.getString(R.string.dictation_unavailable)); return }
        service = try { recognizerService() } catch (e: IllegalStateException) {
            Log.e(TAG, e.message!!)
            say("idle", error = ctx.getString(R.string.dictation_unavailable))
            return
        }
        kept = ""; heard = ""; stopping = false; recording = false; retries = 0
        lastWords = System.currentTimeMillis()
        renew()
    }

    fun stop() {
        if (recognizer == null) return
        stopping = true
        recognizer?.stopListening() // onResults follows with the settled text
        main.postDelayed({ if (stopping && recognizer != null) finish() }, STOP_MS)
    }

    fun cancel() {
        if (recognizer == null) return
        recognizer?.cancel()
        release()
        say("idle")
    }

    // A recognition ended: its words kept; the next one, unless the dictation stops or stayed quiet too long.
    private fun settle(words: String) {
        if (words.isNotBlank()) { kept = listOf(kept, words).filter { it.isNotBlank() }.joinToString(" "); lastWords = System.currentTimeMillis() }
        heard = ""
        if (stopping || System.currentTimeMillis() - lastWords > QUIET_MS) finish() else recognizer?.startListening(intent)
    }

    private fun renew() {
        recognizer?.destroy()
        recognizer = SpeechRecognizer.createSpeechRecognizer(ctx, service).apply { setRecognitionListener(listener) }
        recognizer?.startListening(intent)
    }

    // While Kepler is the digital assistant, the default recognizer is its placeholder (KeplerRecognitionService):
    // another installed one then; null keeps the system default.
    private fun recognizerService(): ComponentName? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
        if (!ctx.getSystemService(RoleManager::class.java).isRoleHeld(RoleManager.ROLE_ASSISTANT)) return null
        val other = ctx.packageManager.queryIntentServices(Intent(RecognitionService.SERVICE_INTERFACE), 0)
            .map { ComponentName(it.serviceInfo.packageName, it.serviceInfo.name) }
            .firstOrNull { it.packageName != ctx.packageName }
            ?: throw IllegalStateException("Kepler is the digital assistant and no other speech recognizer is installed")
        Log.i(TAG, "Kepler is the digital assistant — dictating with ${other.flattenToShortString()}")
        return other
    }

    private fun finish(error: String? = null) {
        val t = text
        release()
        if (error != null) say("idle", error = error) else say("idle", text = t)
    }

    private fun release() {
        main.removeCallbacksAndMessages(null)
        recognizer?.destroy()
        recognizer = null
        stopping = false
        recording = false
    }
}
