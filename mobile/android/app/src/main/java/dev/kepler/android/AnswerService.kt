package dev.kepler.android

import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

/**
 * Keeps an answer going while the app is in the background: without a foreground service the phone freezes the app,
 * the answer's stream stalls and its voice stops. Runs from the owner's question (asked in the app, so the service may
 * start) to the answer's end; its quiet notification shows what the assistant is doing and mutes or stops it.
 * The wake word's own service already holds the app for the answers it starts.
 */
class AnswerService : Service() {
    companion object {
        private const val TAG = "AnswerService"
        const val NOTIFICATION_ID = 1003

        fun start(ctx: Context) {
            try {
                ctx.startForegroundService(Intent(ctx, AnswerService::class.java))
            } catch (e: Exception) {
                // Android refuses a start from the background (a notification's "Reply" with the app closed): the
                // answer still runs while the phone lets it.
                Log.w(TAG, "not started: ${e.message}")
            }
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, AnswerService::class.java))
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var watch: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        Notifications.ensureChannels(this)
        val first = notification(KeplerSession.phase.value, null)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, first, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(NOTIFICATION_ID, first)
        }
        watch?.cancel() // started again by the next question while it runs
        watch = scope.launch {
            combine(KeplerSession.phase, KeplerSession.transcript) { phase, list -> phase to doing(list) }
                .distinctUntilChanged()
                .collect { (phase, line) ->
                    try {
                        NotificationManagerCompat.from(this@AnswerService).notify(NOTIFICATION_ID, notification(phase, line))
                    } catch (e: SecurityException) {
                        Log.w(TAG, "notification not updated: ${e.message}")
                    }
                }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    // What the answer under way says or does last: its sentence playing, else its latest step.
    private fun doing(list: List<TranscriptEntry>): String? {
        val live = list.lastOrNull { !it.fromOwner && it.live } ?: return null
        return live.current?.takeIf { it.isNotBlank() }
            ?: live.steps.lastOrNull()?.let { s -> if (s.detail.isBlank()) s.tool else "${s.tool} · ${s.detail}" }
    }

    private fun notification(phase: Phase, line: String?) =
        NotificationCompat.Builder(this, Notifications.ANSWER_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_tile_kepler)
            .setContentTitle(getString(if (phase == Phase.Speaking) R.string.answer_speaking else R.string.answer_working))
            .apply { if (line != null) setContentText(line).setStyle(NotificationCompat.BigTextStyle().bigText(line)) }
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setContentIntent(
                PendingIntent.getActivity(this, NOTIFICATION_ID, MainActivity.openIntent(this), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT),
            )
            .addAction(
                0, getString(if (phase == Phase.Speaking) R.string.answer_mute else R.string.answer_stop),
                PendingIntent.getBroadcast(this, NOTIFICATION_ID, Intent(this, AnswerActionReceiver::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT),
            )
            .build()
}

/** The notification's button: mutes the answer speaking, stops one still thinking (KeplerSession.interrupt). */
class AnswerActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        KeplerSession.interrupt()
    }
}
