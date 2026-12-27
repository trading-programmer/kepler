package dev.kepler.android

import android.content.Context
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/**
 * The Keplers the app is paired with (Settings.servers): one is active — the orbit, the voice, the deck and the wake
 * word are its —, the others still bring their messages and questions as notifications (Feeds.others). Switching,
 * saving and removing go through here, so what the old one showed goes and the new one is read at once.
 */
object Keplers {
    private const val TAG = "Keplers"

    /** The one the app was on before (a double tap on the bar's face goes back to it); null since the app started. */
    @Volatile var before: String? = null
        private set

    /** Makes [id] the active Kepler. */
    suspend fun activate(ctx: Context, id: String) {
        val app = ctx.applicationContext
        val was = Settings.activeServer(app).first()?.id
        if (was == id) return
        before = was
        Settings.setActiveServer(app, id)
        switched(app)
    }

    /** A checked server from the setup, a pairing link or the settings: kept (by its address) and made active. */
    suspend fun save(ctx: Context, cfg: ServerConfig) {
        val app = ctx.applicationContext
        val before = Settings.activeServer(app).first()?.id
        val id = Settings.saveServer(app, cfg)
        KeplerSession.scope.launch { Whereabouts.takeBack(app) }
        if (id != before) switched(app) else readActive(app)
        name(app, id)
    }

    /** Forgets a Kepler; when it was the active one, the first left takes over (none left: the setup shows). */
    suspend fun remove(ctx: Context, id: String) {
        val app = ctx.applicationContext
        val wasActive = Settings.activeServer(app).first()?.id == id
        Settings.removeServer(app, id)
        KeplerSession.scope.launch { Whereabouts.takeBack(app) }
        if (wasActive) switched(app)
    }

    /** Labels the Keplers that have no name yet with their assistant's (an older version kept none). */
    suspend fun nameMissing(ctx: Context) {
        val app = ctx.applicationContext
        for (s in Settings.servers(app).first()) if (s.name.isBlank()) name(app, s.id)
    }

    private suspend fun name(app: Context, id: String) {
        try {
            val s = Settings.serverOf(app, id) ?: return
            if (s.name.isNotBlank()) return // the owner's own name for it stays
            val name = Server.ping(s.config).name
            if (name.isNotBlank()) Settings.setServerName(app, id, name)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "no name from ${id.take(8)}: ${e.message}")
        }
    }

    // The active Kepler changed: the deck, the status, the conversation and the listener are the new one's.
    private suspend fun switched(app: Context) {
        DeckStore.reset()
        TrainingStore.reset()
        StatusStore.reload(app)
        Settings.activeServer(app).first()?.id?.let { Feeds.seen(it); KeplerSession.switched(it) }
        // The listener reads its server when it starts.
        if (WakeWordService.isRunning && !WakeTest.running) {
            WakeWordService.stop(app)
            WakeWordService.start(app)
        }
        readActive(app)
    }

    private suspend fun readActive(app: Context) {
        DeckStore.refresh()
        Feeds.proactive(app)
        Feeds.status(app)
    }
}
