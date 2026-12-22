package dev.kepler.android

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tanh

/**
 * The voice made for the phone's call mode, which plays it dull and low: less of the low end, more of what makes speech
 * clear, and louder, held below full scale. In the samples: Android's own equalizer turns everything down by as much as
 * it lifts a band (heard on an S25).
 */
internal object CallSound {
    private const val LOW_HZ = 180.0
    private const val CLEAR_HZ = 2200.0
    private const val CLEAR_DB = 9.0
    private const val LOUD = 0.22 // the speech's level (RMS) of full scale
    private const val MOST = 5.0
    private const val HEADER = 44

    /** A 16-bit mono WAV, as the offline voice comes; anything else (a cloud voice's MP3) as it is. */
    fun clearer(wav: ByteArray): ByteArray {
        val b = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN)
        val plain = wav.size > HEADER && String(wav, 0, 4) == "RIFF" && String(wav, 36, 4) == "data" && b.getShort(22).toInt() == 1 && b.getShort(34).toInt() == 16
        if (!plain) return wav
        val rate = b.getInt(24).toDouble()
        val x = DoubleArray((wav.size - HEADER) / 2) { b.getShort(HEADER + it * 2) / 32768.0 }
        highPass(rate).run(x)
        highShelf(rate).run(x)
        val loud = x.filter { it > 0.01 || it < -0.01 } // the pauses do not count
        if (loud.isEmpty()) return wav
        val gain = (LOUD / sqrt(loud.sumOf { it * it } / loud.size)).coerceAtMost(MOST)
        val out = ByteBuffer.wrap(wav.copyOf()).order(ByteOrder.LITTLE_ENDIAN)
        x.forEachIndexed { i, v -> out.putShort(HEADER + i * 2, (tanh(v * gain) * 32000).toInt().toShort()) }
        return out.array()
    }

    private class Biquad(b0: Double, b1: Double, b2: Double, a0: Double, a1: Double, a2: Double) {
        private val n0 = b0 / a0
        private val n1 = b1 / a0
        private val n2 = b2 / a0
        private val d1 = a1 / a0
        private val d2 = a2 / a0
        fun run(x: DoubleArray) {
            var s1 = 0.0
            var s2 = 0.0
            for (i in x.indices) {
                val v = x[i]
                val y = n0 * v + s1
                s1 = n1 * v - d1 * y + s2
                s2 = n2 * v - d2 * y
                x[i] = y
            }
        }
    }

    // Robert Bristow-Johnson's Audio EQ Cookbook, Q and slope for no bump.
    private fun highPass(rate: Double): Biquad {
        val w = 2 * PI * LOW_HZ / rate
        val c = cos(w)
        val a = sin(w) / sqrt(2.0)
        return Biquad((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + a, -2 * c, 1 - a)
    }

    private fun highShelf(rate: Double): Biquad {
        val g = 10.0.pow(CLEAR_DB / 40)
        val w = 2 * PI * CLEAR_HZ / rate
        val c = cos(w)
        val k = 2 * sqrt(g) * sin(w) / sqrt(2.0)
        return Biquad(
            g * ((g + 1) + (g - 1) * c + k), -2 * g * ((g - 1) + (g + 1) * c), g * ((g + 1) + (g - 1) * c - k),
            (g + 1) - (g - 1) * c + k, 2 * ((g - 1) - (g + 1) * c), (g + 1) - (g - 1) * c - k,
        )
    }
}
