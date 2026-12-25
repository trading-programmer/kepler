package dev.kepler.android

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PcmTest {
    private fun wav(rate: Int, channels: Int, vararg x: Short): ByteArray {
        val b = ByteBuffer.allocate(44 + x.size * 2).order(ByteOrder.LITTLE_ENDIAN)
        b.put("RIFF".toByteArray()).putInt(36 + x.size * 2).put("WAVEfmt ".toByteArray()).putInt(16).putShort(1).putShort(channels.toShort())
        b.putInt(rate).putInt(rate * 2 * channels).putShort((2 * channels).toShort()).putShort(16).put("data".toByteArray()).putInt(x.size * 2)
        x.forEach { b.putShort(it) }
        return b.array()
    }

    @Test fun `a plain WAV is read as it is`() {
        val p = Pcm.wav(wav(48000, 1, 1, -2, 300))!!
        assertEquals(48000, p.rate)
        assertArrayEquals(shortArrayOf(1, -2, 300), p.samples)
        assertNull(Pcm.wav(wav(48000, 2, 1, -2)))
        assertNull(Pcm.wav(ByteArray(200) { 7 }))
    }

    @Test fun `another rate keeps the time`() {
        val p = Pcm(shortArrayOf(0, 100, 200, 300), 24000).at(48000)
        assertArrayEquals(shortArrayOf(0, 50, 100, 150, 200, 250, 300, 300), p.samples)
        assertEquals(2, Pcm(ShortArray(4), 48000).at(24000).samples.size)
    }
}
