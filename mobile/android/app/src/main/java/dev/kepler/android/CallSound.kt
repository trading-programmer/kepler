package dev.kepler.android

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tanh

/**
 * The voice made for the phone's call mode, which plays it dull and low: less of the low end, more of what makes speech
 * clear, and louder, held below full scale. In the samples: Android's own equalizer turns everything down by as much as
 * it lifts a band (heard on an S25). One for a line: its pieces go on from each other, cut in the middle of a word perhaps.
 */
internal class CallSound(rate: Int) {
    private companion object {
        const val LOW_HZ = 180.0
        const val CLEAR_HZ = 2200.0
        const val CLEAR_DB = 9.0
        const val LOUD = 0.22 // the speech's level (RMS) of full scale
        const val MOST = 5.0
    }

    private val low = highPass(rate.toDouble())
    private val clear = highShelf(rate.toDouble())
    private var power = 0.0 // of all that was loud so far, the pauses do not count
    private var count = 0
    private var gain = 0.0

    fun clearer(samples: ShortArray): ShortArray {
        val x = DoubleArray(samples.size) { samples[it] / 32768.0 }
        low.run(x)
        clear.run(x)
        for (v in x) if (v > 0.01 || v < -0.01) { power += v * v; count++ }
        val to = if (count == 0) 1.0 else (LOUD / sqrt(power / count)).coerceAtMost(MOST)
        val from = if (gain == 0.0) to else gain
        gain = to
        return ShortArray(x.size) { (tanh(x[it] * (from + (to - from) * it / x.size)) * 32000).toInt().toShort() }
    }

    private class Biquad(b0: Double, b1: Double, b2: Double, a0: Double, a1: Double, a2: Double) {
        private val n0 = b0 / a0
        private val n1 = b1 / a0
        private val n2 = b2 / a0
        private val d1 = a1 / a0
        private val d2 = a2 / a0
        private var s1 = 0.0
        private var s2 = 0.0
        fun run(x: DoubleArray) {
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
