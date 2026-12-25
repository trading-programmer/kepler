package dev.kepler.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import androidx.core.app.NotificationCompat
import java.util.concurrent.atomic.AtomicInteger

/** Notifications for proactive messages and session questions, each with a spoken "Reply" action. */
object Notifications {
    const val PROACTIVE_CHANNEL_ID = "kepler_proactive"
    const val CALL_CHANNEL_ID = "kepler_calls"
    const val CALL_ONGOING_CHANNEL_ID = "kepler_call_ongoing"
    const val ANSWER_CHANNEL_ID = "kepler_answer"
    const val INSTANT_CHANNEL_ID = "kepler_instant"

    // Android shows at most three actions on a notification.
    private const val MAX_ACTIONS = 3

    // Starts at 2000 to avoid collision with WakeWordService's foreground id (1001).
    private val notifIdSeq = AtomicInteger(2000)

    fun ensureChannels(ctx: Context) {
        val mgr = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (mgr.getNotificationChannel(PROACTIVE_CHANNEL_ID) == null) {
            mgr.createNotificationChannel(
                NotificationChannel(PROACTIVE_CHANNEL_ID, ctx.getString(R.string.channel_messages), NotificationManager.IMPORTANCE_HIGH).apply {
                    description = ctx.getString(R.string.channel_messages_desc)
                    enableVibration(true)
                    setShowBadge(true)
                },
            )
        }
        if (mgr.getNotificationChannel(CALL_CHANNEL_ID) == null) {
            mgr.createNotificationChannel(
                NotificationChannel(CALL_CHANNEL_ID, ctx.getString(R.string.channel_calls), NotificationManager.IMPORTANCE_HIGH).apply {
                    description = ctx.getString(R.string.channel_calls_desc)
                    setSound(
                        RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build(),
                    )
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 900, 700, 900, 700)
                    lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                    setShowBadge(false)
                },
            )
        }
        if (mgr.getNotificationChannel(ANSWER_CHANNEL_ID) == null) {
            mgr.createNotificationChannel(
                NotificationChannel(ANSWER_CHANNEL_ID, ctx.getString(R.string.channel_answer), NotificationManager.IMPORTANCE_LOW).apply {
                    description = ctx.getString(R.string.channel_answer_desc)
                    setShowBadge(false)
                },
            )
        }
        if (mgr.getNotificationChannel(INSTANT_CHANNEL_ID) == null) {
            mgr.createNotificationChannel(
                NotificationChannel(INSTANT_CHANNEL_ID, ctx.getString(R.string.instant), NotificationManager.IMPORTANCE_MIN).apply {
                    description = ctx.getString(R.string.instant_hint)
                    setShowBadge(false)
                },
            )
        }
        if (mgr.getNotificationChannel(CALL_ONGOING_CHANNEL_ID) == null) {
            mgr.createNotificationChannel(
                NotificationChannel(CALL_ONGOING_CHANNEL_ID, ctx.getString(R.string.channel_call_ongoing), NotificationManager.IMPORTANCE_LOW).apply {
                    description = ctx.getString(R.string.channel_call_ongoing_desc)
                    setShowBadge(false)
                },
            )
        }
    }

    /**
     * A proactive message: a tap opens the app, "Reply" asks the assistant by voice. [server]: the Kepler it is from
     * (the app switches to it on a tap); null: the active one. [place]: what the tap opens in its page instead.
     */
    fun post(ctx: Context, title: String, detail: String, server: String? = null, place: String? = null) {
        val mgr = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val id = notifIdSeq.incrementAndGet()

        val openPending = PendingIntent.getActivity(
            ctx, id * 2, if (server != null && place != null) MainActivity.placeIntent(ctx, Place(server, place)) else MainActivity.openIntent(ctx, server),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        val notif = NotificationCompat.Builder(ctx, PROACTIVE_CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(detail.take(120))
            .setStyle(NotificationCompat.BigTextStyle().bigText(detail))
            .setSmallIcon(R.drawable.ic_tile_kepler)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setContentIntent(openPending)
            .addAction(android.R.drawable.ic_btn_speak_now, ctx.getString(R.string.action_reply), replyPending(ctx, id, server))
            .build()

        mgr.notify(id, notif)
    }

    /** A link the assistant sent: a tap opens [url] itself, not the app. */
    fun postLink(ctx: Context, title: String, url: String) {
        val mgr = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val id = notifIdSeq.incrementAndGet()
        val open = PendingIntent.getActivity(
            ctx, id * 2, Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notif = NotificationCompat.Builder(ctx, PROACTIVE_CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(url)
            .setSmallIcon(R.drawable.ic_tile_kepler)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setContentIntent(open)
            .build()
        mgr.notify(id, notif)
    }

    /**
     * A session's question. Up to three options become buttons that answer the card right from the shade
     * (DeckAnswerReceiver); a free slot keeps the spoken "Reply". A tap opens the sessions.
     */
    fun postCard(ctx: Context, title: String, message: String, card: CallCard, server: String? = null) {
        val mgr = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val id = notifIdSeq.incrementAndGet()

        val builder = NotificationCompat.Builder(ctx, PROACTIVE_CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(message.take(120))
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setSmallIcon(R.drawable.ic_tile_kepler)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setContentIntent(deckPending(ctx, id, server))

        val buttons = if (card.options.size <= MAX_ACTIONS) card.options else emptyList()
        buttons.forEachIndexed { i, option ->
            val answer = PendingIntent.getBroadcast(
                ctx, id * MAX_ACTIONS + i, DeckAnswerReceiver.intent(ctx, card.id, option, id, title, server),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            builder.addAction(0, option, answer)
        }
        if (buttons.size < MAX_ACTIONS) {
            builder.addAction(android.R.drawable.ic_btn_speak_now, ctx.getString(R.string.action_reply), replyPending(ctx, id, server))
        }

        mgr.notify(id, builder.build())
    }

    /** Replaces notification [id] with a one-line state ("Sending: …", "Answered: …", the error), without alerting again. */
    fun replace(ctx: Context, id: Int, title: String, text: String, inProgress: Boolean, server: String? = null) {
        val mgr = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val notif = NotificationCompat.Builder(ctx, PROACTIVE_CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setSmallIcon(R.drawable.ic_tile_kepler)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setContentIntent(deckPending(ctx, id, server))
            .apply { if (inProgress) setProgress(0, 0, true) }
            .build()
        mgr.notify(id, notif)
    }

    fun cancel(ctx: Context, id: Int) {
        (ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(id)
    }

    private fun replyPending(ctx: Context, id: Int, server: String?): PendingIntent = PendingIntent.getActivity(
        ctx, id * 2 + 1, MainActivity.listenIntent(ctx, cancelNotificationId = id, server = server),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun deckPending(ctx: Context, id: Int, server: String?): PendingIntent = PendingIntent.getActivity(
        ctx, id * 2, MainActivity.deckIntent(ctx, server),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
}
