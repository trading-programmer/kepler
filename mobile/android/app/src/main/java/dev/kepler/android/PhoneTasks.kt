package dev.kepler.android

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.media.session.MediaSessionManager
import android.os.Build
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.IOException

/**
 * What a Kepler has this phone do at once: a task comes as the answer to the request held open for its messages
 * (Feeds.instant, "Messages at once"), how it went goes back as POST /api/mobile/task.
 *
 *   play  the play key for one app ([PhoneTask.app], a package name): music goes on where it stopped, the app closed and
 *         the screen off or not
 */
object PhoneTasks {
    private const val TAG = "PhoneTasks"
    private const val PLAY_MS = 15_000L
    private const val LOOK_MS = 250L
    // Sound for this many looks in a row is music, one of the app's own cues is shorter.
    private const val HEARD = 4
    private const val TABLET_DP = 600

    /** What the waiting request says about this device: its name (the one Spotify shows too), and the tasks it knows. */
    fun about(ctx: Context): Map<String, String> = mapOf(
        "device" to (android.provider.Settings.Global.getString(ctx.contentResolver, android.provider.Settings.Global.DEVICE_NAME) ?: Build.MODEL),
        "tablet" to if (ctx.resources.configuration.smallestScreenWidthDp >= TABLET_DP) "1" else "0",
        "can" to "play",
    )

    /** Does [task] and reports to [server]. On its own: the next wait begins meanwhile, a new network does not end it. */
    fun run(ctx: Context, server: SavedServer, task: PhoneTask) {
        val app = ctx.applicationContext
        KeplerSession.scope.launch {
            InstantService.awake(app) {
                val error = when (task.kind) {
                    "play" -> play(app, task.app)
                    else -> "this version of the app does not know \"${task.kind}\""
                }
                Log.i(TAG, "${task.kind} ${task.app}: ${error ?: "done"}")
                try {
                    Server.post(server.config, "/api/mobile/task", buildJsonObject {
                        put("id", task.id)
                        put("ok", error == null)
                        if (error != null) put("error", error)
                    })
                } catch (e: IOException) {
                    Log.w(TAG, "not reported: ${e.message}")
                } catch (e: ServerHttpException) {
                    Log.w(TAG, "not reported: ${e.message}")
                }
            }
        }
    }

    // → null once music is heard, else why not.
    private suspend fun play(ctx: Context, pkg: String): String? {
        val audio = ctx.getSystemService(AudioManager::class.java)
        val events = listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP).map { key(it) }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || keyGoesTo(ctx) == pkg) {
            events.forEach { audio.dispatchMediaKeyEvent(it) }
        } else {
            // Another app played last and would get the key: it goes to this one by name.
            val receiver = receiverOf(ctx, pkg) ?: return "$pkg is not installed on this phone"
            events.forEach { ctx.sendBroadcast(Intent(Intent.ACTION_MEDIA_BUTTON).setComponent(receiver).putExtra(Intent.EXTRA_KEY_EVENT, it)) }
        }
        var heard = 0
        val until = SystemClock.elapsedRealtime() + PLAY_MS
        while (SystemClock.elapsedRealtime() < until) {
            delay(LOOK_MS)
            heard = if (audio.isMusicActive) heard + 1 else 0
            if (heard >= HEARD) return null
        }
        return "$pkg got the play key, but no music was heard"
    }

    private fun key(action: Int): KeyEvent {
        val now = SystemClock.uptimeMillis()
        return KeyEvent(now, now, action, KeyEvent.KEYCODE_MEDIA_PLAY, 0)
    }

    // The app Android gives a media key to: the one that played last, closed or not.
    private fun keyGoesTo(ctx: Context): String? =
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) null
        else ctx.getSystemService(MediaSessionManager::class.java).mediaKeyEventSessionPackageName

    private fun receiverOf(ctx: Context, pkg: String): ComponentName? =
        ctx.packageManager.queryBroadcastReceivers(Intent(Intent.ACTION_MEDIA_BUTTON).setPackage(pkg), 0)
            .firstOrNull()?.activityInfo?.let { ComponentName(it.packageName, it.name) }
}
