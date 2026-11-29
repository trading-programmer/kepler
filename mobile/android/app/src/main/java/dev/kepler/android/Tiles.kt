package dev.kepler.android

import android.app.PendingIntent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/** Quick Settings "Kepler": opens the app and starts listening right away. */
class ListenTileService : TileService() {

    override fun onStartListening() {
        qsTile?.apply {
            state = Tile.STATE_INACTIVE
            updateTile()
        }
    }

    override fun onClick() {
        val intent = MainActivity.listenIntent(this)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startActivityAndCollapse(
                PendingIntent.getActivity(
                    this, 0, intent,
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                ),
            )
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(intent)
        }
    }
}

/** Quick Settings "Do not disturb": phone-local DND (wake word paused, notifications muted). */
class DndTileService : TileService() {

    override fun onStartListening() = render()

    override fun onClick() {
        PhoneDnd.set(this, !PhoneDnd.on.value)
        render()
    }

    private fun render() {
        val tile = qsTile ?: return
        val on = PhoneDnd.on.value
        tile.state = if (on) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) tile.subtitle = getString(if (on) R.string.on else R.string.off)
        tile.updateTile()
    }
}
