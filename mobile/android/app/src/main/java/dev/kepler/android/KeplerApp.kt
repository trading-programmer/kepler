package dev.kepler.android

import android.app.Application
import android.content.pm.ApplicationInfo
import android.webkit.WebView
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking

class KeplerApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // A debug build's pages can be inspected from a computer (chrome://inspect, adb): the orbit runs in a WebView.
        if (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) WebView.setWebContentsDebuggingEnabled(true)
        // Before anything reads the server: the one server of an older version becomes the first of the list.
        runBlocking { Settings.migrate(this@KeplerApp) }
        KeplerSession.init(this)
        DeckStore.init(this)
        // Small synchronous reads so tiles and the widget see the persisted state at once.
        PhoneDnd.load(this)
        StatusStore.load(this)
        TrainingStore.load(this)
        WakeModels.load(this)
        Notifications.ensureChannels(this)
        // Proactive messages and questions while the app is closed: a poll every 15 minutes.
        BackgroundSync.schedule(this)
        KeplerSession.scope.launch { InstantService.ensure(this@KeplerApp) }
        KeplerSession.scope.launch { Whereabouts.watch(this@KeplerApp) }
        if (BuildConfig.DEBUG) DebugReceiver.register(this)
    }
}
