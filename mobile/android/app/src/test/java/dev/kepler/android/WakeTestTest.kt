package dev.kepler.android

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WakeTestTest {
    @After
    fun reset() = WakeTest.clear()

    private fun feed(vararg chunks: FloatArray) = chunks.forEach { WakeTest.feed(it) }
    private val quiet = floatArrayOf(0f, 0f)

    @Test
    fun aRiseAboveTheFloorIsOneEventWithItsPeak() {
        WakeTest.begin(WakeTest.Mode.Say, listOf("kepler", "nova"), 80)
        // A dip under the floor shorter than 240 ms stays the same event.
        feed(floatArrayOf(0.3f, 0f), floatArrayOf(0.8f, 0.1f), floatArrayOf(0.1f, 0f), floatArrayOf(0.6f, 0f), quiet, quiet, quiet)
        val s = WakeTest.stats.value!!
        assertEquals(listOf("kepler" to 0.8f), s.events.map { it.word to it.peak })
        assertEquals(listOf(1, 1, 1), WakeTest.THRESHOLDS.map { WakeTest.count(s, "kepler", it) })
        assertEquals(0, WakeTest.count(s, "nova", 0.3f))
    }

    @Test
    fun eachWordCountsAtEachThreshold() {
        WakeTest.begin(WakeTest.Mode.Background, listOf("kepler", "nova"), 80)
        feed(floatArrayOf(0.35f, 0.9f), quiet, quiet, quiet, floatArrayOf(0.55f, 0f), quiet, quiet, quiet)
        val s = WakeTest.stats.value!!
        assertEquals(listOf(2, 1, 0), WakeTest.THRESHOLDS.map { WakeTest.count(s, "kepler", it) })
        assertEquals(listOf(1, 1, 1), WakeTest.THRESHOLDS.map { WakeTest.count(s, "nova", it) })
    }

    @Test
    fun anEventUnderWayCountsWhenTheTestEnds() {
        WakeTest.begin(WakeTest.Mode.Say, listOf("kepler"), 80)
        WakeTest.feed(floatArrayOf(0.7f))
        WakeTest.end()
        val s = WakeTest.stats.value!!
        assertEquals(listOf(0.7f), s.events.map { it.peak })
        assertTrue(s.endedAt != null)
        WakeTest.feed(floatArrayOf(0.9f))
        assertEquals("nothing counts after the end", 1, WakeTest.stats.value!!.events.size)
    }

    @Test
    fun theReportHasCountsPerHourInTheBackground() {
        WakeTest.begin(WakeTest.Mode.Background, listOf("nova"), 90)
        feed(floatArrayOf(0.6f), floatArrayOf(0f), floatArrayOf(0f), floatArrayOf(0f))
        WakeTest.end()
        val s = WakeTest.stats.value!!.let { it.copy(endedAt = it.startedAt + 1_800_000) } // half an hour
        val report = WakeTest.report(s, 88)
        assertTrue(report, report.contains("background · 30 min 0 s · battery 90% → 88%"))
        assertTrue(report, report.contains("nova  ≥0.30: 1 (2.0/h)  ≥0.50: 1 (2.0/h)  ≥0.70: 0 (0.0/h)"))
    }

    @Test
    fun aWordIsNamedByItsFile() {
        assertEquals("kepler", WakeModels.wordName("kepler.onnx"))
        assertEquals("hey_nova_v0_1", WakeModels.wordName("Hey_Nova v0.1.onnx"))
    }
}
