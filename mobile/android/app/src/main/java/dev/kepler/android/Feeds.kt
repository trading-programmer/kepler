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
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Instant
import java.util.concurrent.TimeUnit

/**
 * What the server brings up on its own, without a push service: the app polls it — every 30 s (proactive messages,
 * status) and 15 s (the deck) while it is in front, and every 15 minutes in the background (BackgroundSync).
 *
 *   proactive  GET /api/chat/proactive-since → a notification per new row routed "phone"; the avatar reads it out while the app shows
 *   status     GET /api/mobile/status → do-not-disturb, next meeting, mails that need the owner (StatusStore, the widget)
 *   cards      each new open session question in the deck snapshot → a notification with its options; urgent ones ring
 *
 * Phone-local do-not-disturb keeps them silent (they still count as seen).
 */
object Feeds {
    private const val TAG = "KeplerFeeds"
    private const val DECK_MS = 15_000L
    private const val FEED_MS = 30_000L

    private val proactiveLock = Mutex()
    private val cardsLock = Mutex()

    /** Polls while the caller's scope lives (MainActivity: while it is started). */
    suspend fun foreground(ctx: Context) = coroutineScope {
        launch { while (true) { DeckStore.refresh(); delay(DECK_MS) } }
        launch { while (true) { proactive(ctx); status(ctx); delay(FEED_MS) } }
    }

    /** One background round (BackgroundSync). The deck first: its open questions keep their repeats out of the feed. */
    suspend fun background(ctx: Context) {
        DeckStore.refresh()
        proactive(ctx)
        status(ctx)
    }

    /**
     * New proactive messages for the phone since the last read (ServerParse.phoneMessages). The first read only sets
     * the watermark: no backlog of old ones.
     */
    suspend fun proactive(ctx: Context) = proactiveLock.withLock {
        try {
            val cfg = Settings.server(ctx).first() ?: return@withLock
            val since = Settings.proactiveSince(ctx).first()
            val items = ServerParse.proactive(Server.get(cfg, "/api/chat/proactive-since", since?.let { mapOf("since" to it) } ?: emptyMap()))
            val open = ServerParse.openCards(DeckStore.view.value.snapshot?.sessions.orEmpty())
            if (since != null) ServerParse.phoneMessages(items, open).forEach { show(ctx, it) }
            val mark = ServerParse.proactiveWatermark(since, items) ?: Instant.now().toString()
            if (mark != since) Settings.setProactiveSince(ctx, mark)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "proactive feed failed: ${e.message}")
        }
    }

    /** One proactive message: a notification, and the figure reads it out while the app is visible. */
    fun show(ctx: Context, item: ProactiveItem) {
        if (PhoneDnd.on.value) return
        val message = item.message.trim()
        val title = ctx.getString(if (item.severity == "high") R.string.notif_title_important else R.string.app_name)
        Notifications.post(ctx, title, message)
        if (KeplerSession.visible.value) KeplerSession.announce(message)
    }

    suspend fun status(ctx: Context) {
        try {
            val cfg = Settings.server(ctx).first() ?: return
            StatusStore.update(ctx, Server.get(cfg, "/api/mobile/status"))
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
    suspend fun cards(ctx: Context, snap: DeckSnapshot) = cardsLock.withLock {
        val open = ServerParse.openCards(snap.sessions)
        val announced = Settings.announcedCards(ctx).first()
        val fresh = open.filter { it.id !in announced }
        if (!PhoneDnd.on.value) for (card in fresh) {
            val title = card.target?.let { ctx.getString(R.string.notif_title_from, it) } ?: ctx.getString(R.string.app_name)
            if (card.urgent) KeplerCall.ring(ctx, CallInfo(title, card.question, card))
            else Notifications.postCard(ctx, title, card.question, card)
        }
        val keep = open.map { it.id }.toSet()
        val next = announced.filter { it in keep }.toSet() + fresh.map { it.id }
        if (next != announced) Settings.setAnnouncedCards(ctx, next)
    }
}

/** The background round: WorkManager every 15 minutes while a network is up. */
class BackgroundSync(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        Feeds.background(applicationContext)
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
