package dev.kepler.android

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.math.sqrt
import org.junit.Assert.assertTrue
import org.junit.Test

class CallSoundTest {
    private val rate = 22050

    private fun sound(level: Double, vararg hz: Double) = ShortArray(rate) { i -> (hz.sumOf { sin(2 * PI * it * i / rate) } * level * 32767).toInt().toShort() }
    private fun real(x: ShortArray) = DoubleArray(x.size) { x[it] / 32768.0 }
    private fun rms(x: DoubleArray) = sqrt(x.sumOf { it * it } / x.size)
    private fun part(x: DoubleArray, hz: Double) = abs(x.indices.sumOf { x[it] * sin(2 * PI * hz * it / rate) } / x.size)

    @Test fun `quiet speech gets clearer and louder and stays below full scale`() {
        val before = real(sound(0.05, 400.0, 5000.0))
        val after = real(CallSound(rate).clearer(sound(0.05, 400.0, 5000.0)))
        assertTrue(part(after, 5000.0) / part(after, 400.0) > 2 * part(before, 5000.0) / part(before, 400.0))
        assertTrue(rms(after) > 2 * rms(before))
        assertTrue(real(CallSound(rate).clearer(sound(0.5, 400.0, 5000.0))).all { abs(it) < 0.98 })
    }

    @Test fun `a piece goes on from the one before it, louder or not`() {
        val x = sound(0.05, 200.0)
        for (i in rate / 2 until rate) x[i] = (x[i] * 2).toShort() // the second half of a word is louder
        val c = CallSound(rate)
        val y = real(c.clearer(x.copyOfRange(0, 9001)) + c.clearer(x.copyOfRange(9001, rate)))
        val step = { at: Int -> abs(y[at] - y[at - 1]) }
        assertTrue(step(9001) <= (8900 until 9000).maxOf(step) * 1.05)
    }
}
