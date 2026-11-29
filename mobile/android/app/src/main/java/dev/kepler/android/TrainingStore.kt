package dev.kepler.android

import android.content.Context
import android.util.Log
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/**
 * The Training screen's questions where there is no network (work through them on the couch or on a train): the
 * last stack the server sent and the answers it has not carried out yet, kept in a file so that neither a dead zone
 * nor an app restart loses them. An answer waits [UNDO_MS] (Undo takes it back while it has not gone out), then goes
 * as the deck command `answer` with the question's checkId, one after the other, while the server is reachable. One
 * it never confirmed goes again a minute later: the server leaves a settled question alone.
 */
object TrainingStore {
    private const val TAG = "TrainingStore"
    const val UNDO_MS = 5_000L
    private const val RETRY_MS = 60_000L

    /** An answer on its way; [recommended]: as Help me had recommended (the round's summary counts those). */
    @Serializable
    data class Answer(val checkId: Long, val text: String, val recommended: Boolean = false, val at: Long = 0)

    /**
     * The training: the stack in the order its questions first came (a recommendation arriving must not swap the card
     * under the thumb), the answers on their way, the ones carried out until the stack drops them, and why the server
     * refused the last one.
     */
    @Serializable
    data class Training(
        val cards: List<TrainingCard> = emptyList(),
        val outbox: List<Answer> = emptyList(),
        val done: List<Long> = emptyList(),
        val error: String? = null,
    ) {
        /** The questions still to answer, the next one first. */
        val stack: List<TrainingCard> get() = (outbox.map { it.checkId } + done).toSet().let { gone -> cards.filterNot { it.checkId in gone } }
    }

    /** This app run's answers: how many, how many as Help me recommended. */
    data class Round(val answered: Int = 0, val agreed: Int = 0)

    private val _state = MutableStateFlow(Training())
    val state: StateFlow<Training> = _state.asStateFlow()

    private val _round = MutableStateFlow(Round())
    val round: StateFlow<Round> = _round.asStateFlow()

    // The answer out right now (Undo cannot take it back).
    private val _sending = MutableStateFlow<Long?>(null)
    val sending: StateFlow<Long?> = _sending.asStateFlow()

    private var sender: Job? = null
    private val tried = ConcurrentHashMap<Long, Long>()

    /** The stack from the file, and every change to it written back, one after the other (the latest wins). */
    fun load(ctx: Context) {
        val f = File(ctx.filesDir, "training.json")
        // A cache: one that does not read starts the stack afresh — the next snapshot brings it back.
        if (f.exists()) {
            try {
                _state.value = serverJson.decodeFromString(Training.serializer(), f.readText())
            } catch (e: Exception) {
                Log.w(TAG, "training.json unreadable, starting empty: ${e.message}")
            }
        }
        DeckStore.scope.launch {
            _state.drop(1).collect { s ->
                val tmp = File(f.parentFile, "${f.name}.tmp")
                tmp.writeText(serverJson.encodeToString(Training.serializer(), s))
                if (!tmp.renameTo(f)) Log.w(TAG, "training.json not replaced")
            }
        }
    }

    /** A new server: its questions are not the old one's. */
    fun reset() {
        _state.value = Training()
        _round.value = Round()
    }

    /** A full snapshot arrived: known questions keep their place, new ones go to the end, settled ones leave. */
    fun took(fresh: List<TrainingCard>) {
        _state.update { t ->
            val byId = fresh.associateBy { it.checkId }
            val known = t.cards.map { it.checkId }.toSet()
            t.copy(cards = t.cards.mapNotNull { byId[it.checkId] } + fresh.filter { it.checkId !in known }, done = t.done.filter { it in byId })
        }
        flush()
    }

    fun answer(card: TrainingCard, text: String) {
        val help = card.help?.takeIf { it.state == "done" }
        val agreed = help != null && (text.equals(help.recommend, ignoreCase = true) || (help.recommend == "text" && text == help.text))
        _state.update { t -> t.copy(outbox = t.outbox + Answer(card.checkId, text, agreed, System.currentTimeMillis()), error = null) }
        _round.update { r -> Round(r.answered + 1, r.agreed + if (agreed) 1 else 0) }
        DeckStore.scope.launch { delay(UNDO_MS); flush() }
    }

    /** The last answer back on the stack, unless it is out already; false when there is none to take back. */
    fun undo(): Boolean {
        var undone: Answer? = null
        _state.update { t ->
            undone = null
            val last = t.outbox.lastOrNull()?.takeIf { it.checkId != _sending.value } ?: return@update t
            undone = last
            t.copy(outbox = t.outbox.dropLast(1))
        }
        val u = undone ?: return false
        _round.update { r -> Round((r.answered - 1).coerceAtLeast(0), (r.agreed - if (u.recommended) 1 else 0).coerceAtLeast(0)) }
        return true
    }

    fun clearError() = _state.update { it.copy(error = null) }

    /** The answers due, one at a time while the server is reachable; the next snapshot or answer starts it again. */
    fun flush() {
        synchronized(this) {
            if (sender?.isActive == true) return
            sender = DeckStore.scope.launch { send() }
        }
    }

    private suspend fun send() {
        while (DeckStore.view.value.online) {
            val now = System.currentTimeMillis()
            val due = { a: Answer -> now - a.at >= UNDO_MS && now - (tried[a.checkId] ?: 0L) >= RETRY_MS }
            val a = _state.value.outbox.firstOrNull(due) ?: return
            _sending.value = a.checkId
            // Taken back between the look and now: it stays on the stack.
            if (!_state.value.outbox.contains(a)) { _sending.value = null; continue }
            val r = try {
                DeckStore.runCommand("answer", buildJsonObject { put("checkId", a.checkId); put("text", a.text) })
            } finally {
                _sending.value = null
            }
            when {
                r.status == DeckCommandStatus.Done -> _state.update { t -> t.copy(outbox = t.outbox - a, done = t.done + a.checkId) }
                // Refused: the card comes back with why.
                r.refused -> _state.update { t -> t.copy(outbox = t.outbox - a, error = r.error) }
                else -> tried[a.checkId] = now
            }
        }
    }
}
