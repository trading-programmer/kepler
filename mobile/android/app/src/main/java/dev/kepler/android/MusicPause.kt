package dev.kepler.android

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager

/**
 * Music on the phone pauses while the owner's microphone is open (it would talk over them, and through a speaker the mic
 * hears it) and plays on once they have spoken (the recorders release it; KeplerSession.setPhase(Idle) too, should a turn
 * end without). The answer's own voice pauses it again while it speaks (AudioQueue).
 */
object MusicPause {
    private val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ASSISTANT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build(),
        )
        // Its own listener: without one it shares the app's single focus client with the answer's voice (AudioQueue),
        // and whichever ends first frees the music for both.
        .setOnAudioFocusChangeListener { }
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
