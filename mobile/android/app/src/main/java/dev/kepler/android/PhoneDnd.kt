package dev.kepler.android

import android.content.ComponentName
import android.content.Context
import android.service.quicksettings.TileService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking

/**
 * Phone-local do-not-disturb: the wake word pauses (mic released) and proactive
 * messages and questions stay silent on the phone. Independent of the server's DND.
 */
object PhoneDnd {
    private val _on = MutableStateFlow(false)
    val on: StateFlow<Boolean> = _on.asStateFlow()

    fun load(ctx: Context) {
        _on.value = runBlocking { Settings.phoneDnd(ctx).first() }
    }

    fun set(ctx: Context, on: Boolean) {
        _on.value = on
        val app = ctx.applicationContext
        KeplerSession.scope.launch(Dispatchers.IO) { Settings.setPhoneDnd(app, on) }
        TileService.requestListeningState(app, ComponentName(app, DndTileService::class.java))
    }
}
