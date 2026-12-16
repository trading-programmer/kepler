package dev.kepler.android

import android.media.AudioManager
import android.media.ToneGenerator
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The tones of a hands-free turn (the wake word, a follow-up): one when the microphone opens, one when what was said
 * goes off — a rising double tone — or nothing was heard — a low one.
 */
object Cues {
    private const val VOLUME = 70
    private const val OPEN_MS = 120
    private const val END_MS = 300

    /** The microphone opens: awaited, so the beep is over before it listens. */
    suspend fun listening() = tone(ToneGenerator.TONE_PROP_BEEP, OPEN_MS)

    /** The recording ended: plays beside what follows (the answer takes seconds, the tone a third of one). */
    fun ended(scope: CoroutineScope, sent: Boolean) {
        scope.launch { tone(if (sent) ToneGenerator.TONE_PROP_ACK else ToneGenerator.TONE_PROP_NACK, END_MS) }
    }

    private suspend fun tone(type: Int, ms: Int) {
        val tone = ToneGenerator(AudioManager.STREAM_MUSIC, VOLUME)
        try {
            tone.startTone(type, ms)
            delay(ms + 60L)
        } finally {
            tone.release()
        }
    }
}
