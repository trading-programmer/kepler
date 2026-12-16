package dev.kepler.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * An option button on a question notification: answers the card on the server and replaces the notification with
 * the outcome.
 */
class DeckAnswerReceiver : BroadcastReceiver() {

    companion object {
        private const val EXTRA_CARD_ID = "cardId"
        private const val EXTRA_TEXT = "text"
        private const val EXTRA_NOTIFICATION_ID = "notificationId"
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_SERVER = "server"

        fun intent(ctx: Context, cardId: String, text: String, notificationId: Int, title: String, server: String?): Intent =
            Intent(ctx, DeckAnswerReceiver::class.java)
                .putExtra(EXTRA_CARD_ID, cardId)
                .putExtra(EXTRA_TEXT, text)
                .putExtra(EXTRA_NOTIFICATION_ID, notificationId)
                .putExtra(EXTRA_TITLE, title)
                .apply { if (server != null) putExtra(EXTRA_SERVER, server) }
    }

    override fun onReceive(context: Context, intent: Intent) {
        val cardId = requireNotNull(intent.getStringExtra(EXTRA_CARD_ID)) { "answer without card id" }
        val text = requireNotNull(intent.getStringExtra(EXTRA_TEXT)) { "answer without text" }
        val title = requireNotNull(intent.getStringExtra(EXTRA_TITLE)) { "answer without title" }
        val notificationId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, -1)
        require(notificationId >= 0) { "answer without notification id" }
        val server = intent.getStringExtra(EXTRA_SERVER)

        val app = context.applicationContext
        // Drops the buttons at once, so a second tap can't send twice.
        Notifications.replace(app, notificationId, title, app.getString(R.string.answer_sending, text), inProgress = true, server = server)
        // Background broadcast: goAsync keeps it alive well past the command's 15 s call timeout.
        val pending = goAsync()
        DeckStore.scope.launch {
            try {
                val cmd = DeckStore.runCommand(
                    "answer",
                    buildJsonObject {
                        put("cardId", cardId)
                        put("text", text)
                    },
                    server,
                )
                val line = when (cmd.status) {
                    DeckCommandStatus.Done -> app.getString(R.string.answer_done, text)
                    DeckCommandStatus.Failed -> app.getString(R.string.answer_failed, text, cmd.error.orEmpty())
                    DeckCommandStatus.Pending -> error("runCommand returned while pending")
                }
                Notifications.replace(app, notificationId, title, line, inProgress = false, server = server)
            } finally {
                pending.finish()
            }
        }
    }
}
