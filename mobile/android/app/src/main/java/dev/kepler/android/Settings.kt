package dev.kepler.android

import android.content.Context
import androidx.datastore.preferences.core.MutablePreferences
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import java.util.UUID

private val Context.dataStore by preferencesDataStore(name = "kepler_settings")

/** A Kepler the app is paired with: its address and token, and the assistant's name it gave (GET /api/ping). */
@Serializable
data class SavedServer(val id: String, val url: String, val token: String, val name: String = "") {
    val config: ServerConfig get() = ServerConfig(url, token)
    /** Its name in the app: the assistant's, else the host of its address. */
    val label: String get() = name.ifBlank { url.substringAfter("://").substringBefore("/").substringBefore(":") }
}

object Settings {
    // Before there were several servers: the one server; its status, proactive watermark and announced cards below.
    private val SERVER_URL = stringPreferencesKey("server_url")
    private val SERVER_TOKEN = stringPreferencesKey("server_token")
    private val SERVERS = stringPreferencesKey("servers")
    private val ACTIVE_SERVER = stringPreferencesKey("active_server")
    private val PHONE_DND = booleanPreferencesKey("phone_dnd")
    private val INSTANT = booleanPreferencesKey("instant")
    private val DIRECT = booleanPreferencesKey("direct")
    private val QUIET = booleanPreferencesKey("quiet")
    private val SERVER_STATUS = stringPreferencesKey("server_status")
    private val LAST_TAB = stringPreferencesKey("last_tab")
    private val WAKE_WORD = stringPreferencesKey("wake_word")
    private val PROACTIVE_SINCE = stringPreferencesKey("proactive_since")
    private val ANNOUNCED_CARDS = stringSetPreferencesKey("announced_cards")

    // Per server: its last status, the newest proactive message handled, the question cards announced.
    private fun statusKey(id: String) = stringPreferencesKey("server_status:$id")
    private fun proactiveKey(id: String) = stringPreferencesKey("proactive_since:$id")
    private fun announcedKey(id: String) = stringSetPreferencesKey("announced_cards:$id")

    private val listSerializer = ListSerializer(SavedServer.serializer())
    private fun serversOf(p: Preferences): List<SavedServer> =
        p[SERVERS]?.let { serverJson.decodeFromString(listSerializer, it) }.orEmpty()
    private fun MutablePreferences.putServers(list: List<SavedServer>) {
        this[SERVERS] = serverJson.encodeToString(listSerializer, list)
    }
    private fun activeOf(p: Preferences): SavedServer? =
        serversOf(p).let { list -> list.firstOrNull { it.id == p[ACTIVE_SERVER] } ?: list.firstOrNull() }

    /** Once at start: the one server of before becomes the first of the list, with its state. */
    suspend fun migrate(ctx: Context) {
        ctx.dataStore.edit { p ->
            if (p[SERVERS] != null) return@edit
            val url = p[SERVER_URL]?.takeIf { it.isNotBlank() }
            val token = p[SERVER_TOKEN]?.takeIf { it.isNotBlank() }
            if (url != null && token != null) {
                val id = UUID.randomUUID().toString()
                p.putServers(listOf(SavedServer(id, url, token)))
                p[ACTIVE_SERVER] = id
                p[PROACTIVE_SINCE]?.let { p[proactiveKey(id)] = it }
                p[ANNOUNCED_CARDS]?.let { p[announcedKey(id)] = it }
                p[SERVER_STATUS]?.let { p[statusKey(id)] = it }
            } else {
                p.putServers(emptyList())
            }
            p.remove(SERVER_URL)
            p.remove(SERVER_TOKEN)
            p.remove(PROACTIVE_SINCE)
            p.remove(ANNOUNCED_CARDS)
            p.remove(SERVER_STATUS)
        }
    }

    /** The Keplers this app is paired with, in the order they were added. */
    fun servers(ctx: Context): Flow<List<SavedServer>> = ctx.dataStore.data.map { serversOf(it) }

    /** The Kepler the app shows and talks to; null until one is set up (the setup screen shows then). */
    fun activeServer(ctx: Context): Flow<SavedServer?> = ctx.dataStore.data.map { activeOf(it) }

    /** The active Kepler's address and token. */
    fun server(ctx: Context): Flow<ServerConfig?> = activeServer(ctx).map { it?.config }

    suspend fun serverOf(ctx: Context, id: String): SavedServer? = servers(ctx).first().firstOrNull { it.id == id }

    /**
     * Saves a checked server and makes it the active one: the one at its address gets the new token, another address
     * is added. Returns its id.
     */
    suspend fun saveServer(ctx: Context, cfg: ServerConfig): String {
        var id = ""
        ctx.dataStore.edit { p ->
            val list = serversOf(p)
            val same = list.firstOrNull { it.url == cfg.url }
            id = same?.id ?: UUID.randomUUID().toString()
            p.putServers(if (same != null) list.map { if (it.id == id) it.copy(token = cfg.token) else it } else list + SavedServer(id, cfg.url, cfg.token))
            p[ACTIVE_SERVER] = id
        }
        return id
    }

    /** The assistant's name a server gave, kept for its label. */
    suspend fun setServerName(ctx: Context, id: String, name: String) {
        ctx.dataStore.edit { p -> p.putServers(serversOf(p).map { if (it.id == id) it.copy(name = name) else it }) }
    }

    suspend fun setActiveServer(ctx: Context, id: String) {
        ctx.dataStore.edit { p ->
            require(serversOf(p).any { it.id == id }) { "no server $id" }
            p[ACTIVE_SERVER] = id
        }
    }

    /** Forgets a server and its state; when it was the active one, the first left takes over. */
    suspend fun removeServer(ctx: Context, id: String) {
        ctx.dataStore.edit { p ->
            val rest = serversOf(p).filter { it.id != id }
            p.putServers(rest)
            if (p[ACTIVE_SERVER] == id) {
                val next = rest.firstOrNull()
                if (next != null) p[ACTIVE_SERVER] = next.id else p.remove(ACTIVE_SERVER)
            }
            p.remove(statusKey(id))
            p.remove(proactiveKey(id))
            p.remove(announcedKey(id))
        }
    }

    // The tab shown last (MainActivity Tab's name): the app opens there again, after its process was gone too.
    fun lastTab(ctx: Context): Flow<String?> =
        ctx.dataStore.data.map { it[LAST_TAB] }

    suspend fun setLastTab(ctx: Context, name: String) {
        ctx.dataStore.edit { it[LAST_TAB] = name }
    }

    // The wake word the listener answers to: one of the imported words (WakeModels.words); none chosen, the first.
    fun wakeWord(ctx: Context): Flow<String?> =
        ctx.dataStore.data.map { it[WAKE_WORD] }

    suspend fun setWakeWord(ctx: Context, word: String) {
        ctx.dataStore.edit { it[WAKE_WORD] = word }
    }

    // Phone-local do-not-disturb: pauses the wake word, mutes notifications on the phone.
    fun phoneDnd(ctx: Context): Flow<Boolean> =
        ctx.dataStore.data.map { it[PHONE_DND] ?: false }

    suspend fun setPhoneDnd(ctx: Context, on: Boolean) {
        ctx.dataStore.edit { it[PHONE_DND] = on }
    }

    // "Messages at once" (InstantService): off unless turned on, for it costs battery and a standing notification.
    fun instant(ctx: Context): Flow<Boolean> =
        ctx.dataStore.data.map { it[INSTANT] ?: false }

    suspend fun setInstant(ctx: Context, on: Boolean) {
        ctx.dataStore.edit { it[INSTANT] = on }
    }

    // The owner's messages straight to the server's assistant session, past its quick front desk: on unless turned off.
    fun direct(ctx: Context): Flow<Boolean> =
        ctx.dataStore.data.map { it[DIRECT] ?: true }

    suspend fun setDirect(ctx: Context, on: Boolean) {
        ctx.dataStore.edit { it[DIRECT] = on }
    }

    // Answers as text only, nothing spoken (a seminar, a train): off unless turned on.
    fun quiet(ctx: Context): Flow<Boolean> =
        ctx.dataStore.data.map { it[QUIET] ?: false }

    suspend fun setQuiet(ctx: Context, on: Boolean) {
        ctx.dataStore.edit { it[QUIET] = on }
    }

    // The active server's last status (raw JSON) — survives restarts, feeds the widget.
    fun serverStatus(ctx: Context): Flow<String?> =
        ctx.dataStore.data.map { p -> activeOf(p)?.let { p[statusKey(it.id)] } }

    suspend fun setServerStatus(ctx: Context, id: String, json: String) {
        ctx.dataStore.edit { it[statusKey(id)] = json }
    }

    suspend fun clearServerStatus(ctx: Context) {
        ctx.dataStore.edit { p -> activeOf(p)?.let { p.remove(statusKey(it.id)) } }
    }

    // A server's newest proactive message already handled (its ISO timestamp); null before the first read.
    fun proactiveSince(ctx: Context, id: String): Flow<String?> =
        ctx.dataStore.data.map { it[proactiveKey(id)] }

    suspend fun setProactiveSince(ctx: Context, id: String, iso: String) {
        ctx.dataStore.edit { it[proactiveKey(id)] = iso }
    }

    // A server's session questions (card ids) a notification was posted for, while they are still open.
    fun announcedCards(ctx: Context, id: String): Flow<Set<String>> =
        ctx.dataStore.data.map { it[announcedKey(id)] ?: emptySet() }

    suspend fun setAnnouncedCards(ctx: Context, id: String, ids: Set<String>) {
        ctx.dataStore.edit { it[announcedKey(id)] = ids }
    }
}
