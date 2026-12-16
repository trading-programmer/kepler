package dev.kepler.android

import android.content.Context
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

enum class DeckCommandStatus { Pending, Done, Failed }

/**
 * A command the phone sent, as the UI shows it. `text` is an answer's text; [refused]: the server said no (sending it
 * again changes nothing), not merely a network failure.
 */
data class DeckCommand(val status: DeckCommandStatus, val text: String? = null, val error: String? = null, val refused: Boolean = false)

/** The deck in the UI: the last snapshot that loaded, whether the last poll reached the server, the last error. */
data class DeckView(val snapshot: DeckSnapshot? = null, val online: Boolean = false, val error: String? = null)

/**
 * The server's Session Deck over HTTP: the snapshot (GET /api/deck/snapshot, polled while the app is in front and by
 * the background job) and the commands the phone sends back (POST /api/deck/command: answer a card, Help me, a
 * training answer). Each new snapshot also posts the notifications for questions not announced yet (Feeds.cards).
 */
object DeckStore {
    private const val TAG = "DeckStore"

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private lateinit var app: Context
    private val refreshing = Mutex()

    private val _view = MutableStateFlow(DeckView())
    val view: StateFlow<DeckView> = _view.asStateFlow()

    private val _commands = MutableStateFlow<Map<String, DeckCommand>>(emptyMap())
    val commands: StateFlow<Map<String, DeckCommand>> = _commands.asStateFlow()

    fun init(ctx: Context) {
        app = ctx.applicationContext
    }

    /** Commands are tracked per action and subject (a card id, a training question). */
    fun commandKey(action: String, subject: String = ""): String = "$action/$subject"

    /** A new server: what the old one showed goes. */
    fun reset() {
        _view.value = DeckView()
        _commands.value = emptyMap()
    }

    /** Reads the snapshot once; false when the server could not be read. */
    suspend fun refresh(): Boolean = refreshing.withLock {
        try {
            val server = Settings.activeServer(app).first() ?: throw NoServerException()
            val snap = ServerParse.deckSnapshot(Server.get(server.config, "/api/deck/snapshot"))
            _view.value = DeckView(snapshot = snap, online = true)
            if (snap.full) TrainingStore.took(snap.training)
            Feeds.cards(app, server, snap)
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: NoServerException) {
            false
        } catch (e: Exception) {
            Log.w(TAG, "snapshot failed: ${e.message}")
            _view.update { it.copy(online = false, error = e.message ?: e.javaClass.simpleName) }
            false
        }
    }

    /** Sends a command in the background; its pending / done / failed state shows in [commands]. */
    fun sendCommand(action: String, payload: JsonObject) {
        scope.launch { runCommand(action, payload) }
    }

    /**
     * Sends a command and returns the server's result. Also used by the notification buttons, which need it in hand;
     * [server]: the Kepler a notification came from (null: the active one).
     */
    suspend fun runCommand(action: String, payload: JsonObject, server: String? = null): DeckCommand {
        // Per card, per training question (a Training card names its check).
        val subject = when (action) {
            "answer", "help" -> payload.stringOrNull("checkId")?.let { "check-$it" } ?: payload.stringOrNull("cardId").orEmpty()
            else -> ""
        }
        val key = commandKey(action, subject)
        val text = if (action == "answer") payload.stringOrNull("text") else null
        _commands.update { it + (key to DeckCommand(DeckCommandStatus.Pending, text)) }
        val result = try {
            val cfg = Server.config(app, server)
            val body = buildJsonObject {
                put("action", action)
                put("payload", payload)
            }
            val r = serverJson.decodeFromString(DeckCommandResult.serializer(), Server.post(cfg, "/api/deck/command", body))
            if (r.ok) DeckCommand(DeckCommandStatus.Done, text)
            else DeckCommand(DeckCommandStatus.Failed, text, r.error ?: "refused", refused = true)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "command $action failed: ${e.message}")
            DeckCommand(DeckCommandStatus.Failed, text, e.message ?: e.javaClass.simpleName, refused = e is ServerHttpException && e.code in 400..499)
        }
        _commands.update { it + (key to result) }
        if (result.status == DeckCommandStatus.Done) scope.launch { refresh() }
        return result
    }

    private fun JsonObject.stringOrNull(name: String): String? = (get(name) as? JsonPrimitive)?.content
}
