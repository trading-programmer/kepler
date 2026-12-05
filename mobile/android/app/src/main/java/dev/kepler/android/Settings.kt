package dev.kepler.android

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

private val Context.dataStore by preferencesDataStore(name = "kepler_settings")

object Settings {
    private val SERVER_URL = stringPreferencesKey("server_url")
    private val SERVER_TOKEN = stringPreferencesKey("server_token")
    private val PHONE_DND = booleanPreferencesKey("phone_dnd")
    private val DIRECT = booleanPreferencesKey("direct")
    private val QUIET = booleanPreferencesKey("quiet")
    private val SERVER_STATUS = stringPreferencesKey("server_status")
    private val LAST_TAB = stringPreferencesKey("last_tab")
    private val PROACTIVE_SINCE = stringPreferencesKey("proactive_since")
    private val ANNOUNCED_CARDS = stringSetPreferencesKey("announced_cards")

    /** The server this app talks to; null until one is set up (the setup screen shows then). */
    fun server(ctx: Context): Flow<ServerConfig?> = ctx.dataStore.data.map { p ->
        val url = p[SERVER_URL]?.takeIf { it.isNotBlank() } ?: return@map null
        val token = p[SERVER_TOKEN]?.takeIf { it.isNotBlank() } ?: return@map null
        ServerConfig(url, token)
    }

    /** Saves a checked server; a new server starts its proactive feed and question watch afresh. */
    suspend fun setServer(ctx: Context, cfg: ServerConfig) {
        ctx.dataStore.edit {
            if (it[SERVER_URL] != cfg.url) {
                it.remove(PROACTIVE_SINCE)
                it.remove(ANNOUNCED_CARDS)
                it.remove(SERVER_STATUS)
            }
            it[SERVER_URL] = cfg.url
            it[SERVER_TOKEN] = cfg.token
        }
    }

    // The tab shown last (MainActivity Tab's name): the app opens there again, after its process was gone too.
    fun lastTab(ctx: Context): Flow<String?> =
        ctx.dataStore.data.map { it[LAST_TAB] }

    suspend fun setLastTab(ctx: Context, name: String) {
        ctx.dataStore.edit { it[LAST_TAB] = name }
    }

    // Phone-local do-not-disturb: pauses the wake word, mutes notifications on the phone.
    fun phoneDnd(ctx: Context): Flow<Boolean> =
        ctx.dataStore.data.map { it[PHONE_DND] ?: false }

    suspend fun setPhoneDnd(ctx: Context, on: Boolean) {
        ctx.dataStore.edit { it[PHONE_DND] = on }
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

    // Last status read from the server (raw JSON) — survives restarts, feeds the widget.
    fun serverStatus(ctx: Context): Flow<String?> =
        ctx.dataStore.data.map { it[SERVER_STATUS] }

    suspend fun setServerStatus(ctx: Context, json: String) {
        ctx.dataStore.edit { it[SERVER_STATUS] = json }
    }

    suspend fun clearServerStatus(ctx: Context) {
        ctx.dataStore.edit { it.remove(SERVER_STATUS) }
    }

    // The newest proactive message already handled (the server's ISO timestamp); null before the first read.
    fun proactiveSince(ctx: Context): Flow<String?> =
        ctx.dataStore.data.map { it[PROACTIVE_SINCE] }

    suspend fun setProactiveSince(ctx: Context, iso: String) {
        ctx.dataStore.edit { it[PROACTIVE_SINCE] = iso }
    }

    // The session questions (card ids) a notification was posted for, while they are still open.
    fun announcedCards(ctx: Context): Flow<Set<String>> =
        ctx.dataStore.data.map { it[ANNOUNCED_CARDS] ?: emptySet() }

    suspend fun setAnnouncedCards(ctx: Context, ids: Set<String>) {
        ctx.dataStore.edit { it[ANNOUNCED_CARDS] = ids }
    }
}
