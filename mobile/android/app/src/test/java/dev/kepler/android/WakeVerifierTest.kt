package dev.kepler.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

class WakeVerifierTest {
    private val rnd = Random(7)
    private val dim = WakeVerifier.DIM

    // The owner's word: a pattern on a few hundred values plus noise; the rest: noise around another level.
    private val pattern = FloatArray(dim) { if (it % 5 == 0) 1.5f else 0f }
    private fun owner() = FloatArray(dim) { pattern[it] + rnd.nextFloat() - 0.5f }
    private fun other() = FloatArray(dim) { rnd.nextFloat() * 2f - 1f }

    @Test
    fun theCheckLetsTheOwnersWordThroughAndStopsTheRest() {
        val check = WakeVerifier.train(List(30) { owner() }, List(300) { other() })
        // Windows it never saw.
        val passed = List(50) { owner() }.count { check.passes(it) }
        val stopped = List(200) { other() }.count { !check.passes(it) }
        assertTrue("owner passed $passed/50", passed >= 47)
        assertTrue("others stopped $stopped/200", stopped >= 190)
    }

    @Test
    fun itNeedsEnoughOfBoth() {
        val e = runCatching { WakeVerifier.train(List(3) { owner() }, List(300) { other() }) }.exceptionOrNull()
        assertTrue(e?.message.orEmpty(), e?.message.orEmpty().contains("too few samples of the word"))
    }

    @Test
    fun theTestCountsAnEventWithAndWithoutTheVoiceCheck() {
        WakeTest.begin(WakeTest.Mode.Background, listOf("nova"), 80, voiced = listOf(true))
        val quiet = floatArrayOf(0f)
        // A false alarm the check stops (voice 0.1), then the owner's word it lets through (voice 0.9).
        WakeTest.feed(floatArrayOf(0.94f), floatArrayOf(0.1f)); repeat(3) { WakeTest.feed(quiet, floatArrayOf(-1f)) }
        WakeTest.feed(floatArrayOf(0.92f), floatArrayOf(0.9f)); repeat(3) { WakeTest.feed(quiet, floatArrayOf(-1f)) }
        val s = WakeTest.stats.value!!
        assertEquals(2, WakeTest.count(s, "nova", 0.5f))
        assertEquals(1, WakeTest.count(s, "nova", 0.5f, voiced = true))
        assertTrue(WakeTest.report(s, 80).contains("nova + voice  ≥0.30: 1"))
        WakeTest.clear()
    }
}
