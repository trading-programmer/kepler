package dev.kepler.android

import android.content.Context
import android.os.BatteryManager
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.util.Locale

/**
 * The wake-word test (Settings → Wake word → Test): the listener runs every imported word side by side and only
 * counts — no beep, no recording. Each rise of a word's score to [FLOOR] or more is one event with its peak, so one
 * run gives the hits (the word said N times) or the false alarms per hour (nobody said it) at any threshold. A word
 * with a voice check (WakeVerifier) also keeps the check's best score in each event: counted with it and without.
 */
object WakeTest {
    const val FLOOR = 0.2f
    val THRESHOLDS = floatArrayOf(0.3f, 0.5f, 0.7f)
    // 240 ms below the floor ends an event; a longer word's dip in the middle stays one event.
    private const val QUIET_CHUNKS = 3
    private const val MAX_EVENTS = 500

    enum class Mode { Say, Background }

    /** [voice]: the voice check's best score during the event; null for a word without one. */
    data class Event(val atMs: Long, val word: String, val peak: Float, val voice: Float? = null)

    data class Stats(
        val mode: Mode,
        val words: List<String>,
        /** Per word: whether it has a voice check. */
        val voiced: List<Boolean>,
        val startedAt: Long,
        val battery0: Int,
        val live: FloatArray,
        val events: List<Event>,
        val endedAt: Long? = null,
    )

    private val _stats = MutableStateFlow<Stats?>(null)
    val stats: StateFlow<Stats?> = _stats.asStateFlow()

    /** A test under way: the listener only counts. */
    val running: Boolean get() = _stats.value.let { it != null && it.endedAt == null }

    // Per word: the peak of the event under way (0: none) and how many chunks it has been below the floor.
    private var open = FloatArray(0)
    private var quiet = IntArray(0)
    private var voice = FloatArray(0)

    fun battery(ctx: Context): Int =
        (ctx.getSystemService(Context.BATTERY_SERVICE) as BatteryManager).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)

    @Synchronized
    fun begin(mode: Mode, words: List<String>, battery: Int, voiced: List<Boolean> = words.map { false }) {
        open = FloatArray(words.size)
        quiet = IntArray(words.size)
        voice = FloatArray(words.size) { -1f }
        _stats.value = Stats(mode, words, voiced, System.currentTimeMillis(), battery, FloatArray(words.size), emptyList())
    }

    private fun closed(s: Stats, w: Int, at: Long) = Event(at, s.words[w], open[w], voice[w].takeIf { s.voiced[w] }?.coerceAtLeast(0f))

    /** One 80 ms chunk's scores, in the order of the words the test began with; [voices]: their voice checks' (-1: none). */
    @Synchronized
    fun feed(scores: FloatArray, voices: FloatArray? = null) {
        val s = _stats.value ?: return
        if (s.endedAt != null || scores.size != s.words.size) return
        var events = s.events
        for (w in scores.indices) {
            val v = scores[w]
            if (v >= FLOOR) {
                open[w] = maxOf(open[w], v)
                quiet[w] = 0
                voices?.let { voice[w] = maxOf(voice[w], it[w]) }
            } else if (open[w] > 0f && ++quiet[w] >= QUIET_CHUNKS) {
                events = (events + closed(s, w, System.currentTimeMillis())).takeLast(MAX_EVENTS)
                open[w] = 0f
                quiet[w] = 0
                voice[w] = -1f
            }
        }
        _stats.value = s.copy(live = scores.copyOf(), events = events)
    }

    /** The test stopped: an event still under way counts, the clock stops. */
    @Synchronized
    fun end() {
        val s = _stats.value ?: return
        if (s.endedAt != null) return
        val now = System.currentTimeMillis()
        val closing = s.words.indices.filter { open[it] > 0f }.map { closed(s, it, now) }
        open = FloatArray(s.words.size)
        _stats.value = s.copy(live = FloatArray(s.words.size), events = (s.events + closing).takeLast(MAX_EVENTS), endedAt = now)
    }

    @Synchronized
    fun clear() {
        _stats.value = null
    }

    /** A word's events at [threshold]; [voiced]: only those its voice check passed too. */
    fun count(s: Stats, word: String, threshold: Float, voiced: Boolean = false) =
        s.events.count { it.word == word && it.peak >= threshold && (!voiced || (it.voice ?: 0f) >= WakeVerifier.THRESHOLD) }

    /** The run as text to paste: per word its events at each threshold, per hour in the background test. */
    fun report(s: Stats, batteryNow: Int, now: Long = System.currentTimeMillis()): String {
        val ms = (s.endedAt ?: now) - s.startedAt
        val hours = ms / 3_600_000.0
        val f = { v: Float -> String.format(Locale.ROOT, "%.2f", v) }
        return buildString {
            appendLine("Wake-word test · ${s.mode.name.lowercase()} · ${ms / 60_000} min ${(ms / 1000) % 60} s · battery ${s.battery0}% → $batteryNow%")
            for ((i, w) in s.words.withIndex()) {
                for (voiced in if (s.voiced[i]) listOf(false, true) else listOf(false)) {
                    val counts = THRESHOLDS.joinToString("  ") { t ->
                        val n = count(s, w, t, voiced)
                        if (s.mode == Mode.Background && hours > 0) "≥${f(t)}: $n (${String.format(Locale.ROOT, "%.1f", n / hours)}/h)" else "≥${f(t)}: $n"
                    }
                    appendLine("${if (voiced) "$w + voice" else w}  $counts")
                }
            }
            appendLine("events (time, word, peak, voice):")
            for (e in s.events) appendLine("  +${(e.atMs - s.startedAt) / 1000}s ${e.word} ${f(e.peak)}${e.voice?.let { " voice " + f(it) } ?: ""}")
        }
    }
}
