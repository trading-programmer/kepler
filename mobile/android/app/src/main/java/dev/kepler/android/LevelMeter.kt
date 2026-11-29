package dev.kepler.android

import android.os.SystemClock
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.sin

/**
 * Live audio level (0..1) for the avatar: the playback level while the assistant
 * speaks, the mic level while the owner talks. Sources publish from their own
 * threads; the avatar page polls [current] ~30x/s through the JS bridge.
 * When no source has reported recently, [current] returns -1 and the avatar
 * falls back to its built-in speech model.
 */
object LevelMeter {
    private const val FRESH_MS = 250L

    @Volatile private var value = 0f
    @Volatile private var at = -FRESH_MS

    // Debug-build override (DebugReceiver): a fixed level, or a synthetic wave.
    @Volatile var debugLevel: Float? = null
    @Volatile var debugWave = false

    fun publish(level: Float) {
        value = level.coerceIn(0f, 1f)
        at = SystemClock.uptimeMillis()
    }

    fun current(): Float {
        if (debugWave) {
            val t = SystemClock.uptimeMillis() / 1000.0
            return (0.15 + 0.85 * abs(sin(t * PI * 4.6)) * (0.6 + 0.4 * sin(t * 1.7))).toFloat().coerceIn(0f, 1f)
        }
        debugLevel?.let { return it }
        return if (SystemClock.uptimeMillis() - at < FRESH_MS) value else -1f
    }

    /** Maps an int16 RMS / peak amplitude (0..32767) to 0..1 on a dBFS scale. */
    fun fromPcm(amplitude: Float): Float {
        val db = 20f * log10(max(amplitude, 1f) / 32768f)
        return ((db + 55f) / 40f).coerceIn(0f, 1f)
    }
}
