package dev.kepler.android

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.RemoteViews

/**
 * Home-screen widget: next meeting, mails that need the owner, and a mic button
 * that opens the app in listening mode. Redrawn on every status read
 * and every 30 min (so a finished meeting drops off).
 */
class KeplerWidget : AppWidgetProvider() {

    override fun onUpdate(context: Context, manager: AppWidgetManager, appWidgetIds: IntArray) {
        manager.updateAppWidget(appWidgetIds, buildViews(context))
        scheduleMeetingEdge(context, appWidgetIds)
    }

    companion object {
        fun refresh(ctx: Context) {
            val manager = AppWidgetManager.getInstance(ctx)
            val ids = manager.getAppWidgetIds(ComponentName(ctx, KeplerWidget::class.java))
            if (ids.isEmpty()) return
            manager.updateAppWidget(ids, buildViews(ctx))
            scheduleMeetingEdge(ctx, ids)
        }

        // Redraw when the meeting starts ("Now · … until") and when it ends (line drops),
        // even if the server reports nothing new in between.
        private fun scheduleMeetingEdge(ctx: Context, ids: IntArray) {
            val m = StatusStore.status.value?.nextMeeting ?: return
            val now = System.currentTimeMillis()
            val edge = listOfNotNull(parseInstantMs(m.startAt), parseInstantMs(m.endAt)).filter { it > now }.minOrNull() ?: return
            val intent = Intent(ctx, KeplerWidget::class.java)
                .setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids)
            val pending = PendingIntent.getBroadcast(
                ctx, 12, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            (ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager).set(AlarmManager.RTC, edge + 1_000, pending)
        }

        private fun buildViews(ctx: Context): RemoteViews {
            val views = RemoteViews(ctx.packageName, R.layout.widget_kepler)
            val st = StatusStore.status.value
            val now = System.currentTimeMillis()
            val res = ctx.resources

            val meeting = MeetingFormat.line(res, st?.nextMeeting, now, withRelative = false)
            views.setTextViewText(
                R.id.widget_meeting,
                when {
                    st == null -> res.getString(R.string.widget_waiting)
                    meeting == null -> res.getString(R.string.widget_no_meetings)
                    else -> meeting
                },
            )
            val needsYou = st?.needsYou ?: 0
            if (needsYou > 0) {
                views.setTextViewText(R.id.widget_needs_you, MeetingFormat.needsYou(res, needsYou))
                views.setViewVisibility(R.id.widget_needs_you, View.VISIBLE)
            } else {
                views.setViewVisibility(R.id.widget_needs_you, View.GONE)
            }
            val fresh = st != null && StatusStore.isFresh(st, now)
            views.setTextViewText(R.id.widget_label, res.getString(if (st == null || fresh) R.string.widget_next else R.string.widget_next_offline))

            views.setOnClickPendingIntent(
                R.id.widget_root,
                PendingIntent.getActivity(
                    ctx, 10, MainActivity.openIntent(ctx),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                ),
            )
            views.setOnClickPendingIntent(
                R.id.widget_mic,
                PendingIntent.getActivity(
                    ctx, 11, MainActivity.listenIntent(ctx),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                ),
            )
            return views
        }
    }
}
