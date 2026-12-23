package dev.kepler.android

import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/**
 * "Messages at once" (Settings, off unless turned on): holds a request open to each paired Kepler (Feeds.instant), so its
 * messages arrive within seconds while the app is closed. Without a push service that takes a foreground service with
 * its quiet notification. A new network starts the requests over: the old ones hang on the one that is gone.
 */
class InstantService : Service() {
    companion object {
        private const val TAG = "InstantService"
        private const val NOTIFICATION_ID = 1005
        private const val WAKE_MS = 30_000L

        /** Runs it if it is turned on. From the background Android may refuse; the next round tries again. */
        suspend fun ensure(ctx: Context) {
            if (!Settings.instant(ctx).first()) return
            try {
                ctx.startForegroundService(Intent(ctx, InstantService::class.java))
            } catch (e: IllegalStateException) {
                Log.w(TAG, "not started: ${e.message}")
            }
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, InstantService::class.java))
        }

        /** Keeps the phone awake while [work] fetches what has just arrived. */
        suspend fun awake(ctx: Context, work: suspend () -> Unit) {
            val lock = (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "kepler:instant")
            lock.acquire(WAKE_MS)
            try {
                work()
            } finally {
                if (lock.isHeld) lock.release()
            }
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var watch: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        Notifications.ensureChannels(this)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIFICATION_ID, notification())
        }
        if (watch?.isActive != true) {
            watch = scope.launch {
                combine(Settings.servers(this@InstantService).distinctUntilChanged(), networks()) { servers, _ -> servers }
                    .collectLatest { servers ->
                        coroutineScope { for (server in servers) launch { Feeds.instant(this@InstantService, server) } }
                    }
            }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    // The default network, each time it is another one.
    private fun networks(): Flow<Network> = callbackFlow {
        val mgr = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                trySend(network)
            }
        }
        mgr.registerDefaultNetworkCallback(callback)
        awaitClose { mgr.unregisterNetworkCallback(callback) }
    }.conflate()

    private fun notification() =
        NotificationCompat.Builder(this, Notifications.INSTANT_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_tile_kepler)
            .setContentTitle(getString(R.string.instant_notif))
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(
                PendingIntent.getActivity(this, NOTIFICATION_ID, MainActivity.openIntent(this), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT),
            )
            .build()
}

/** The phone started or the app was updated: "messages at once" goes on by itself. */
class InstantStartReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        KeplerSession.scope.launch {
            try {
                InstantService.ensure(context.applicationContext)
            } finally {
                pending.finish()
            }
        }
    }
}
