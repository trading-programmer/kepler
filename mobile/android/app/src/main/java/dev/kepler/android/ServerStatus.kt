package dev.kepler.android

import android.content.Context
import android.content.res.Resources
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.Serializable
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

@Serializable
data class NextMeeting(
    val subject: String = "",
    val startAt: String = "",
    val endAt: String = "",
    val location: String? = null,
)

/** GET /api/mobile/status — [at] is when it was read (the server's stamp, else the moment the app read it). */
@Serializable
data class ServerStatus(
    val dnd: Boolean = false,
    val nextMeeting: NextMeeting? = null,
    val needsYou: Int = 0,
    val at: String = "",
)

/**
 * Latest server status: in memory for the UI, persisted for the widget and the next app start. The app reads it every
 * 30 s while in front and every 15 min in the background; older than [STALE_MS] it counts as stale and its
 * do-not-disturb is no longer trusted.
 */
object StatusStore {
    private const val TAG = "StatusStore"
    private const val STALE_MS = 25 * 60_000L

    // Real reads only — this is what gets persisted and drawn on the widget.
    private val _status = MutableStateFlow<ServerStatus?>(null)
    val status: StateFlow<ServerStatus?> = _status.asStateFlow()

    /** Debug builds only (DebugReceiver): overrides the status in the app UI, in memory only. */
    private val _debugStatus = MutableStateFlow<ServerStatus?>(null)
    val debugStatus: StateFlow<ServerStatus?> = _debugStatus.asStateFlow()

    fun load(ctx: Context) {
        val raw = runBlocking { Settings.serverStatus(ctx).first() } ?: return
        _status.value = parse(raw)
    }

    /** A status read from the Kepler with [id] (the active one). */
    fun update(ctx: Context, id: String, raw: String) {
        val st = parse(raw)?.let { if (it.at.isBlank()) it.copy(at = Instant.now().toString()) else it } ?: return
        _status.value = st
        val app = ctx.applicationContext
        KeplerSession.scope.launch(Dispatchers.IO) {
            Settings.setServerStatus(app, id, serverJson.encodeToString(ServerStatus.serializer(), st))
        }
        KeplerWidget.refresh(app)
    }

    /** Another Kepler is active: its last status kept, or none until it is read. */
    suspend fun reload(ctx: Context) {
        val app = ctx.applicationContext
        _debugStatus.value = null
        _status.value = Settings.serverStatus(app).first()?.let { parse(it) }
        KeplerWidget.refresh(app)
    }

    /** Debug builds only (DebugReceiver): shows a status in the app UI — never persisted, never on the widget. */
    fun showDebug(raw: String) {
        _debugStatus.value = parse(raw) ?: return
    }

    fun clear(ctx: Context) {
        _debugStatus.value = null
        _status.value = null
        val app = ctx.applicationContext
        KeplerSession.scope.launch(Dispatchers.IO) { Settings.clearServerStatus(app) }
        KeplerWidget.refresh(app)
    }

    fun isFresh(st: ServerStatus, nowMs: Long): Boolean {
        val at = parseInstantMs(st.at) ?: return false
        return nowMs - at < STALE_MS
    }

    private fun parse(raw: String): ServerStatus? = try {
        serverJson.decodeFromString(ServerStatus.serializer(), raw)
    } catch (e: Exception) {
        Log.w(TAG, "status parse failed: ${e.message}")
        null
    }
}

fun parseInstantMs(iso: String?): Long? {
    if (iso.isNullOrBlank()) return null
    return try {
        Instant.parse(iso).toEpochMilli()
    } catch (_: Exception) {
        try { OffsetDateTime.parse(iso).toInstant().toEpochMilli() } catch (_: Exception) { null }
    }
}

/** "15:00 Release review · in 37 min" and friends, in the device's language. */
object MeetingFormat {
    private val HHMM = DateTimeFormatter.ofPattern("HH:mm")
    private val WEEKDAY = DateTimeFormatter.ofPattern("EEE")

    /** Null when there is no upcoming or running meeting. */
    fun line(res: Resources, m: NextMeeting?, nowMs: Long, withRelative: Boolean): String? {
        if (m == null) return null
        val start = parseInstantMs(m.startAt) ?: return null
        val end = parseInstantMs(m.endAt) ?: start
        if (end <= nowMs) return null
        val zone = ZoneId.systemDefault()
        val subject = m.subject.ifBlank { res.getString(R.string.meeting_no_subject) }
        if (start <= nowMs) {
            val until = Instant.ofEpochMilli(end).atZone(zone).format(HHMM)
            return res.getString(R.string.meeting_now, subject, until)
        }
        val startLocal = Instant.ofEpochMilli(start).atZone(zone)
        val today = LocalDate.now(zone)
        val time = startLocal.format(HHMM)
        val base = when (startLocal.toLocalDate()) {
            today -> res.getString(R.string.meeting_today, time, subject)
            today.plusDays(1) -> res.getString(R.string.meeting_tomorrow, time, subject)
            else -> res.getString(R.string.meeting_weekday, startLocal.format(WEEKDAY), time, subject)
        }
        return if (withRelative) "$base · ${relative(res, start - nowMs)}" else base
    }

    fun relative(res: Resources, ms: Long): String {
        val min = (ms + 59_999) / 60_000
        return when {
            min < 60 -> res.getString(R.string.meeting_in_min, min)
            min % 60 == 0L -> res.getString(R.string.meeting_in_h, min / 60)
            else -> res.getString(R.string.meeting_in_h_min, min / 60, min % 60)
        }
    }

    /** "1 mail needs you" / "3 mails need you" */
    fun needsYou(res: Resources, n: Int): String = res.getQuantityString(R.plurals.mails_need_you, n, n)
}
