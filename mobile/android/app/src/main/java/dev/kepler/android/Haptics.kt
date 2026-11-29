package dev.kepler.android

import android.content.Context
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager

/** Short haptic cues: a tick when the owner's turn starts, a softer one when the assistant starts talking. */
object Haptics {

    fun tick(ctx: Context) = play(ctx, VibrationEffect.EFFECT_CLICK, 28L, 200)

    fun soft(ctx: Context) = play(ctx, VibrationEffect.EFFECT_TICK, 14L, 70)

    private fun play(ctx: Context, predefined: Int, fallbackMs: Long, fallbackAmp: Int) {
        val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            ctx.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
        }
        if (!vibrator.hasVibrator()) return
        val effect = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            VibrationEffect.createPredefined(predefined)
        } else {
            VibrationEffect.createOneShot(fallbackMs, fallbackAmp)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            // The wake-word cue fires from the foreground service while the app
            // may be in the background — plain touch-usage vibrations get dropped there.
            vibrator.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_COMMUNICATION_REQUEST))
        } else {
            vibrator.vibrate(effect)
        }
    }
}
