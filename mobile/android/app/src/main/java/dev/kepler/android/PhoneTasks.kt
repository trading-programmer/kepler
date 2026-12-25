package dev.kepler.android

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.os.Build
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.IOException

/**
 * What a Kepler has this phone do at once: a task comes as the answer to the request held open for its messages
 * (Feeds.instant, "Messages at once"), how it went goes back as POST /api/mobile/task.
 *
 *   play, pause, next, previous  that key of a headset for one app ([PhoneTask.app], a package name); play goes on where
 *                                the music stopped, the app closed and the screen off or not
 */
object PhoneTasks {
    private const val TAG = "PhoneTasks"
    private const val PLAY_MS = 15_000L
    private const val PAUSE_MS = 5_000L
    private const val LOOK_MS = 250L
    // Sound for this many looks in a row is music, one of the app's own cues is shorter; as many without it are a pause.
    private const val SURE = 4
    private const val TABLET_DP = 600
    private val KEYS = mapOf(
        "play" to KeyEvent.KEYCODE_MEDIA_PLAY,
        "pause" to KeyEvent.KEYCODE_MEDIA_PAUSE,
        "next" to KeyEvent.KEYCODE_MEDIA_NEXT,
        "previous" to KeyEvent.KEYCODE_MEDIA_PREVIOUS,
    )

    /** What the waiting request says about this device: its name (the one Spotify shows too), and the tasks it knows. */
    fun about(ctx: Context): Map<String, String> = mapOf(
        "device" to (android.provider.Settings.Global.getString(ctx.contentResolver, android.provider.Settings.Global.DEVICE_NAME) ?: Build.MODEL),
        "tablet" to if (ctx.resources.configuration.smallestScreenWidthDp >= TABLET_DP) "1" else "0",
        "can" to KEYS.keys.joinToString(","),
    )

    /** Does [task] and reports to [server]. On its own: the next wait begins meanwhile, a new network does not end it. */
    fun run(ctx: Context, server: SavedServer, task: PhoneTask) {
        val app = ctx.applicationContext
        KeplerSession.scope.launch {
            InstantService.awake(app) {
                // Whatever goes wrong with a task is its report, not the app's end.
                val error = try {
                    val key = KEYS[task.kind]
                    if (key == null) "this version of the app does not know \"${task.kind}\"" else press(app, key, task.app)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Log.e(TAG, "${task.kind} failed", e)
                    "${task.kind} failed: ${e.message}"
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

    // → null once music is heard, or for a pause none any more, else why not. The key goes to the app by name: pressed as such it goes to whichever app
    // played last, and Android does not tell this one which that is.
    private suspend fun press(ctx: Context, code: Int, pkg: String): String? {
        val audio = ctx.getSystemService(AudioManager::class.java)
        val receiver = receiverOf(ctx, pkg) ?: return "$pkg is not installed on this phone"
        for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) {
            ctx.sendBroadcast(Intent(Intent.ACTION_MEDIA_BUTTON).setComponent(receiver).putExtra(Intent.EXTRA_KEY_EVENT, event(action, code)))
        }
        val music = code != KeyEvent.KEYCODE_MEDIA_PAUSE
        var sure = 0
        val until = SystemClock.elapsedRealtime() + if (music) PLAY_MS else PAUSE_MS
        while (SystemClock.elapsedRealtime() < until) {
            delay(LOOK_MS)
            sure = if (audio.isMusicActive == music) sure + 1 else 0
            if (sure >= SURE) return null
        }
        return if (music) "$pkg got the key, but no music was heard" else "$pkg got the pause key, but music is still heard"
    }

    private fun event(action: Int, code: Int): KeyEvent {
        val now = SystemClock.uptimeMillis()
        return KeyEvent(now, now, action, code, 0)
    }

    private fun receiverOf(ctx: Context, pkg: String): ComponentName? =
        ctx.packageManager.queryBroadcastReceivers(Intent(Intent.ACTION_MEDIA_BUTTON).setPackage(pkg), 0)
            .firstOrNull()?.activityInfo?.let { ComponentName(it.packageName, it.name) }
}
