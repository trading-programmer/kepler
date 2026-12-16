package dev.kepler.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.util.Log
import androidx.core.content.ContextCompat
import kotlinx.coroutines.launch

/**
 * Debug builds only (registered from KeplerApp behind BuildConfig.DEBUG):
 * drives avatar, subtitles, transcript and notifications from adb without talking to
 * the server, e.g.
 *   adb shell am broadcast -p dev.kepler.android -a dev.kepler.android.DEBUG --es mode speaking --ez wave true
 *   adb shell am broadcast -p dev.kepler.android -a dev.kepler.android.DEBUG --es sub "Good morning."
 * Extras: mode (idle|listening|thinking|speaking|dnd|offline|auto), level (float, <0 clears),
 * wave (bool), sub, owner, assistant, error (strings), clear (bool),
 * status (raw JSON, in memory only — never persisted or put on the widget),
 * proactive (a message text, handled like one from the server's feed),
 * clearStatus (bool, drops the stored server status), dryRun (bool: questions answered locally).
 */
class DebugReceiver : BroadcastReceiver() {

    companion object {
        const val ACTION = "dev.kepler.android.DEBUG"
        private const val TAG = "KeplerDebug"

        fun register(ctx: Context) {
            ContextCompat.registerReceiver(ctx, DebugReceiver(), IntentFilter(ACTION), ContextCompat.RECEIVER_EXPORTED)
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        Log.i(TAG, "debug broadcast: ${intent.extras?.keySet()}")
        intent.getStringExtra("mode")?.let { KeplerSession.debugMode.value = if (it == "auto") null else it }
        if (intent.hasExtra("level")) {
            val v = intent.getFloatExtra("level", -1f)
            LevelMeter.debugLevel = if (v < 0f) null else v
        }
        if (intent.hasExtra("wave")) LevelMeter.debugWave = intent.getBooleanExtra("wave", false)
        if (intent.getBooleanExtra("clear", false)) KeplerSession.clearSession()
        intent.getStringExtra("owner")?.let { KeplerSession.userSaid(it) }
        intent.getStringExtra("assistant")?.let { KeplerSession.keplerSaid(it) }
        intent.getStringExtra("sub")?.let { KeplerSession.sentenceStarted(it, it.split(' ').size * 330L) }
        intent.getStringExtra("error")?.let { KeplerSession.showError(it) }
        intent.getStringExtra("status")?.let { StatusStore.showDebug(it) }
        intent.getStringExtra("proactive")?.let { KeplerSession.scope.launch { Feeds.show(context.applicationContext, ProactiveItem(message = it)) } }
        if (intent.getBooleanExtra("clearStatus", false)) StatusStore.clear(context)
        if (intent.hasExtra("dryRun")) KeplerSession.dryRun = intent.getBooleanExtra("dryRun", false)
    }
}
