package dev.kepler.android

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService
import android.speech.RecognitionService
import android.speech.SpeechRecognizer
import android.util.Log

/**
 * Kepler as the phone's digital assistant (Settings → Default apps → Digital assistant app): the assist gesture and
 * an earbud's "voice assistant" long-press start a hands-free turn. Nothing runs in the service itself.
 */
class KeplerAssistService : VoiceInteractionService()

class KeplerAssistSessionService : VoiceInteractionSessionService() {
    override fun onNewSession(args: Bundle?): VoiceInteractionSession = KeplerAssistSession(this)
}

/** Shown by the system on an assist request: hands the turn on and hides again — Kepler has no overlay of its own. */
class KeplerAssistSession(ctx: Context) : VoiceInteractionSession(ctx) {

    override fun onShow(args: Bundle?, showFlags: Int) {
        super.onShow(args, showFlags)
        Log.i(Assist.TAG, "assist session shown (flags $showFlags)")
        // The wake-word service owns the mic and works with the screen locked; otherwise the turn needs a visible
        // activity, since Android 14 does not let a background app open the mic.
        HeadsetMic.arm()
        if (WakeWordService.isRunning) WakeWordService.trigger(context)
        else startAssistantActivity(Intent(context, AssistActivity::class.java))
        hide()
    }
}

/**
 * Required, not used: the system rejects a voice interaction service without a recognition service. Holding the
 * assistant role also makes this the phone's default speech recognizer, so it answers every request with
 * ERROR_CLIENT; Kepler's own dictation picks another recognizer then (Dictation).
 */
class KeplerRecognitionService : RecognitionService() {

    override fun onStartListening(recognizerIntent: Intent?, listener: Callback) {
        Log.w(Assist.TAG, "speech recognition requested from Kepler's placeholder recognizer — not supported")
        listener.error(SpeechRecognizer.ERROR_CLIENT)
    }

    override fun onCancel(listener: Callback?) = Unit

    override fun onStopListening(listener: Callback?) = Unit
}

/**
 * Trampoline for the assist session and for ACTION_VOICE_COMMAND / ACTION_ASSIST (a headset's voice button, the
 * assist gesture without the assistant role): starts a hands-free turn, then closes. Invisible.
 */
class AssistActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Log.i(Assist.TAG, "assist request: ${intent.action ?: "session"}")
        HeadsetMic.arm()
        if (WakeWordService.isRunning) WakeWordService.trigger(this)
        else startActivity(MainActivity.listenIntent(this))
        finish()
    }
}

internal object Assist {
    const val TAG = "KeplerAssist"
}
