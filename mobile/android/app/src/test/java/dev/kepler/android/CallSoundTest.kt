package dev.kepler.android

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.math.sqrt
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class CallSoundTest {
    private val rate = 22050

    private fun wav(level: Double, vararg hz: Double): ByteArray {
        val n = rate
        val b = ByteBuffer.allocate(44 + n * 2).order(ByteOrder.LITTLE_ENDIAN)
        b.put("RIFF".toByteArray()).putInt(36 + n * 2).put("WAVEfmt ".toByteArray()).putInt(16).putShort(1).putShort(1)
        b.putInt(rate).putInt(rate * 2).putShort(2).putShort(16).put("data".toByteArray()).putInt(n * 2)
        for (i in 0 until n) b.putShort((hz.sumOf { sin(2 * PI * it * i / rate) } * level * 32767).toInt().toShort())
        return b.array()
    }

    private fun samples(wav: ByteArray) = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN).let { b -> DoubleArray((wav.size - 44) / 2) { b.getShort(44 + it * 2) / 32768.0 } }
    private fun rms(x: DoubleArray) = sqrt(x.sumOf { it * it } / x.size)
    private fun part(x: DoubleArray, hz: Double) = abs(x.indices.sumOf { x[it] * sin(2 * PI * hz * it / rate) } / x.size)

    @Test fun `quiet speech gets clearer and louder and stays below full scale`() {
        val before = samples(wav(0.05, 400.0, 5000.0))
        val after = samples(CallSound.clearer(wav(0.05, 400.0, 5000.0)))
        assertTrue(part(after, 5000.0) / part(after, 400.0) > 2 * part(before, 5000.0) / part(before, 400.0))
        assertTrue(rms(after) > 2 * rms(before))
        assertTrue(samples(CallSound.clearer(wav(0.5, 400.0, 5000.0))).all { abs(it) < 0.98 })
    }

    @Test fun `what is no plain WAV stays as it is`() {
        val mp3 = ByteArray(200) { 7 }
        assertSame(mp3, CallSound.clearer(mp3))
    }
}
