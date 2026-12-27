package dev.kepler.android

import android.content.Context
import android.util.Log
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.IOException
import java.time.Instant
import java.util.concurrent.TimeUnit

/**
 * What the server brings up on its own, without a push service: the app polls it — every 30 s (proactive messages,
 * status), 15 s (the deck) and 5 s (the conversation) while it is in front, and every 15 minutes in the background
 * (BackgroundSync). With "messages at once" on, a request held open to each Kepler brings them in seconds (InstantService).
 *
 *   proactive  GET /api/chat/proactive-since → a notification per new row routed "phone"; while the app shows, the figure
 *              brings it up too — aloud when it is the end of work ordered from the phone (the PC stays silent then)
 *   status     GET /api/mobile/status → do-not-disturb, next meeting, mails that need the owner (StatusStore, the widget)
 *   cards      each new open session question in the deck snapshot → a notification with its options; urgent ones ring
 *
 * Phone-local do-not-disturb keeps them silent (they still count as seen). The other Keplers paired (Keplers) are read
 * for their proactive messages and questions only, every minute in front and in each background round; their
 * notifications carry their name and open the app on them.
 */
object Feeds {
    private const val TAG = "KeplerFeeds"
    private const val DECK_MS = 15_000L
    private const val FEED_MS = 30_000L
    private const val OTHERS_MS = 60_000L
    private const val CHAT_MS = 5_000L
    private const val WHERE_MS = 15 * 60_000L
    private const val RETRY_MS = 15_000L
    private const val RETRY_MAX_MS = 300_000L

    private val proactiveLock = Mutex()
    private val cardsLock = Mutex()

    /** Polls while the caller's scope lives (MainActivity: while it is started). */
    suspend fun foreground(ctx: Context) = coroutineScope {
        launch { while (true) { DeckStore.refresh(); delay(DECK_MS) } }
        launch { while (true) { proactive(ctx); status(ctx); delay(FEED_MS) } }
        launch { while (true) { others(ctx); delay(OTHERS_MS) } }
        launch { while (true) { delay(CHAT_MS); KeplerSession.syncHistory() } }
        launch { while (true) { Whereabouts.report(ctx); delay(WHERE_MS) } }
    }

    /** One background round (BackgroundSync). The deck first: its open questions keep their repeats out of the feed. */
    suspend fun background(ctx: Context) {
        DeckStore.refresh()
        proactive(ctx)
        status(ctx)
        others(ctx)
    }

    private val _news = MutableStateFlow<Map<String, Int>>(emptyMap())
    /** How many messages came from each Kepler while the app was on another one (the bar's face counts them). */
    val news: StateFlow<Map<String, Int>> = _news.asStateFlow()
    fun seen(id: String) = _news.update { it - id }

    /** The Keplers not shown: their new questions and proactive messages as notifications. */
    suspend fun others(ctx: Context) {
        val active = Settings.activeServer(ctx).first() ?: return
        for (server in Settings.servers(ctx).first()) {
            if (server.id != active.id) other(ctx, server)
        }
    }

    private suspend fun other(ctx: Context, server: SavedServer) {
        try {
            val snap = ServerParse.deckSnapshot(Server.get(server.config, "/api/deck/snapshot"))
            cards(ctx, server, snap)
            proactive(ctx, server, ServerParse.openCards(snap.sessions))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "${server.label}: ${e.message}")
        }
    }

    /** Reads [server]'s messages, then waits for the next one or for something to do (PhoneTasks), over and over (InstantService). */
    suspend fun instant(ctx: Context, server: SavedServer) {
        var pause = RETRY_MS
        var fresh = true
        while (true) {
            try {
                if (fresh) InstantService.awake(ctx) {
                    if (server.id == Settings.activeServer(ctx).first()?.id) {
                        DeckStore.refresh()
                        proactive(ctx)
                    } else {
                        other(ctx, server)
                    }
                }
                // Still none: the read failed (it is logged there).
                val since = Settings.proactiveSince(ctx, server.id).first() ?: throw IOException("no messages read yet")
                val waited = Server.awaitMessage(server.config, since, PhoneTasks.about(ctx))
                waited.task?.let { PhoneTasks.run(ctx, server, it) }
                fresh = waited.fresh
                pause = RETRY_MS
                if (fresh) delay(1_000) // a read that fails must not spin
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "waiting for ${server.label}: ${e.message}")
                fresh = true
                delay(pause)
                pause = minOf(pause * 2, RETRY_MAX_MS)
            }
        }
    }

    /**
     * New proactive messages for the phone since the last read (ServerParse.phoneMessages). The first read only sets
     * the watermark: no backlog of old ones.
     */
    suspend fun proactive(ctx: Context) {
        val server = Settings.activeServer(ctx).first() ?: return
        proactive(ctx, server, ServerParse.openCards(DeckStore.view.value.snapshot?.sessions.orEmpty()))
    }

    // [open]: the Kepler's open questions, whose repeats in the feed stay out.
    private suspend fun proactive(ctx: Context, server: SavedServer, open: List<CallCard>) = proactiveLock.withLock {
        try {
            val since = Settings.proactiveSince(ctx, server.id).first()
            val items = ServerParse.proactive(Server.get(server.config, "/api/chat/proactive-since", since?.let { mapOf("since" to it) } ?: emptyMap()))
            if (since != null) ServerParse.phoneMessages(items, open).forEach { show(ctx, it, server) }
            val mark = ServerParse.proactiveWatermark(since, items) ?: Instant.now().toString()
            if (mark != since) Settings.setProactiveSince(ctx, server.id, mark)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "proactive feed failed: ${e.message}")
        }
    }

    /**
     * One proactive message: a notification, and the figure brings it up while the app shows its Kepler — aloud when it
     * reports work ordered from the phone. [server]: the Kepler it came from (null: the active one).
     */
    suspend fun show(ctx: Context, item: ProactiveItem, server: SavedServer? = null) {
        val from = server ?: Settings.activeServer(ctx).first() ?: return
        if (from.id != Settings.activeServer(ctx).first()?.id) _news.update { it + (from.id to (it[from.id] ?: 0) + 1) }
        if (PhoneDnd.on.value) return
        val message = item.message.trim()
        val title = titled(ctx, from, ctx.getString(if (item.severity == "high") R.string.notif_title_important else R.string.app_name))
        val link = onlyLink(message)
        if (link != null) Notifications.postLink(ctx, titled(ctx, from, link.text), link.url!!)
        else Notifications.post(ctx, title, message, from.id, item.place)
        if (KeplerSession.visible.value && from.id == Settings.activeServer(ctx).first()?.id) KeplerSession.announce(message, aloud = item.origin == "phone")
    }

    // With more than one Kepler, a notification says whose it is: "Nova · Important", "Nova · From billing".
    private suspend fun titled(ctx: Context, server: SavedServer, title: String): String {
        if (Settings.servers(ctx).first().size < 2) return title
        return if (title == ctx.getString(R.string.app_name)) server.label else "${server.label} · $title"
    }

    suspend fun status(ctx: Context) {
        try {
            val server = Settings.activeServer(ctx).first() ?: return
            StatusStore.update(ctx, server.id, Server.get(server.config, "/api/mobile/status"))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "status failed: ${e.message}")
        }
    }

    /**
     * A snapshot arrived: each open question not announced yet gets its notification (an urgent one rings like a
     * call). The announced set keeps only questions still open, so it never grows past the deck.
     */
    suspend fun cards(ctx: Context, server: SavedServer, snap: DeckSnapshot) = cardsLock.withLock {
        val open = ServerParse.openCards(snap.sessions)
        val announced = Settings.announcedCards(ctx, server.id).first()
        val fresh = open.filter { it.id !in announced }
        if (!PhoneDnd.on.value) for (card in fresh) {
            val title = titled(ctx, server, card.target?.let { ctx.getString(R.string.notif_title_from, it) } ?: ctx.getString(R.string.app_name))
            if (card.urgent) KeplerCall.ring(ctx, CallInfo(title, card.question, card, server.id))
            else Notifications.postCard(ctx, title, card.question, card, server.id)
        }
        val keep = open.map { it.id }.toSet()
        val next = announced.filter { it in keep }.toSet() + fresh.map { it.id }
        if (next != announced) Settings.setAnnouncedCards(ctx, server.id, next)
    }
}

/** The background round: WorkManager every 15 minutes while a network is up. */
class BackgroundSync(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        InstantService.ensure(applicationContext)
        Feeds.background(applicationContext)
        Whereabouts.report(applicationContext)
        return Result.success()
    }

    companion object {
        private const val NAME = "kepler-sync"

        fun schedule(ctx: Context) {
            val request = PeriodicWorkRequestBuilder<BackgroundSync>(15, TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(NAME, ExistingPeriodicWorkPolicy.KEEP, request)
        }
    }
}
