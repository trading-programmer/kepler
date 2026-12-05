package dev.kepler.android

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager

/**
 * Music on the phone pauses when the owner's microphone opens (it would talk over them, and through a speaker the mic
 * hears it) and plays on once the turn is over — the assistant quiet again (KeplerSession.setPhase(Idle)). Typed turns
 * leave it playing; the answer's own voice pauses it while it speaks (AudioQueue).
 */
object MusicPause {
    private val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ASSISTANT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build(),
        )
        .build()
    @Volatile private var held = false

    fun hold(ctx: Context) {
        if (held) return
        held = true
        ctx.getSystemService(AudioManager::class.java).requestAudioFocus(request)
    }

    fun release(ctx: Context) {
        if (!held) return
        held = false
        ctx.getSystemService(AudioManager::class.java).abandonAudioFocusRequest(request)
    }
}
