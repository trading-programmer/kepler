package dev.kepler.android

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.onCompletion
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import java.io.File

/** An urgent session question as a call: [title] names who asks ("Kepler — <repo>"), [message] the question. */
@Serializable
data class CallInfo(val title: String, val message: String, val card: CallCard, val server: String? = null) {
    val caller: String get() = title

    fun toJson(): String = serverJson.encodeToString(serializer(), this)

    companion object {
        fun fromJson(raw: String): CallInfo = serverJson.decodeFromString(serializer(), raw)
    }
}

enum class CallPhase { Ringing, Connecting, Assistant, Listening, Ended }

/** [transcriptFrom]: KeplerSession.transcript size when the call connected — the call screen shows what came after. */
data class CallState(
    val info: CallInfo,
    val phase: CallPhase,
    val transcriptFrom: Int = 0,
    val endReason: String? = null,
)

/**
 * An urgent session question rings like an incoming call; accepted, it becomes
 * a hands-free spoken dialogue with the server: the assistant speaks first, then listen (VAD) → answer →
 * listen … until the card is answered, the owner hangs up, or 60 s pass without speech.
 * Declined, missed or ended unanswered, the normal question notification takes its place.
 */
object KeplerCall {
    private const val TAG = "KeplerCall"
    const val RING_NOTIFICATION_ID = 1101
    const val ONGOING_NOTIFICATION_ID = 1102
    private const val RING_MS = 45_000L
    private const val SILENCE_END_MS = 60_000L
    private const val CARD_POLL_MS = 5_000L
    // A record() without speech ends after its 4 s pre-speech window; much sooner means the mic failed.
    private const val MIC_FAIL_MS = 1_500L
    private const val ENDED_SHOWN_MS = 2_500L

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    private val _state = MutableStateFlow<CallState?>(null)
    val state: StateFlow<CallState?> = _state.asStateFlow()

    /** True while a call holds the mic — the wake-word service steps aside meanwhile. */
    private val _micHeld = MutableStateFlow(false)
    val micHeld: StateFlow<Boolean> = _micHeld.asStateFlow()

    private val resolved = MutableStateFlow(false)
    private var ringTimeout: Job? = null
    private var callJob: Job? = null
    // Card ids whose ring this process already settled (accepted, declined, missed). A ring can
    // outlive the process that posted it (the background job rang): then the set is empty and a
    // decline or the system timeout still turns it into the question notification.
    private val settled = mutableSetOf<String>()

    private fun set(st: CallState?) {
        _state.value = st
        _micHeld.value = st != null && st.phase in setOf(CallPhase.Connecting, CallPhase.Assistant, CallPhase.Listening)
    }

    private fun ringing(info: CallInfo): Boolean =
        _state.value?.let { it.phase == CallPhase.Ringing && it.info.card.id == info.card.id } == true

    /** From a feed's poll: rings, or — while another call is up — posts the plain question notification. */
    fun ring(ctx: Context, info: CallInfo) {
        val app = ctx.applicationContext
        scope.launch {
            if (_state.value != null) {
                Log.i(TAG, "call in progress — ${info.card.id} arrives as a plain question")
                Notifications.postCard(app, info.title, info.message, info.card, info.server)
                return@launch
            }
            set(CallState(info, CallPhase.Ringing))
            val nm = app.getSystemService(NotificationManager::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && !nm.canUseFullScreenIntent()) {
                Log.w(TAG, "full-screen intent not allowed — ringing as a heads-up call notification only " +
                    "(Settings → Apps → Kepler → Full-screen notifications)")
            }
            nm.notify(RING_NOTIFICATION_ID, ringNotification(app, info))
            ringTimeout?.cancel()
            ringTimeout = scope.launch {
                delay(RING_MS)
                if (!ringing(info)) return@launch
                Log.i(TAG, "missed: ${info.card.id}")
                replaceByQuestion(app, info)
            }
        }
    }

    /**
     * Decline (notification or call screen), or the ring timed out (the notification's delete
     * intent): the plain question notification takes the ring's place — once per card.
     */
    fun decline(ctx: Context, info: CallInfo) {
        val st = _state.value
        if (st != null && st.info.card.id == info.card.id && st.phase != CallPhase.Ringing) return   // accepted meanwhile
        replaceByQuestion(ctx.applicationContext, info)
    }

    private fun replaceByQuestion(app: Context, info: CallInfo) {
        if (!settled.add(info.card.id)) return
        ringTimeout?.cancel()
        Notifications.cancel(app, RING_NOTIFICATION_ID)
        if (ringing(info)) set(null)
        Notifications.postCard(app, info.title, info.message, info.card, info.server)
    }

    /** Accept (from the call screen, which is in the foreground — the microphone service may start). */
    fun accept(ctx: Context, info: CallInfo) {
        val app = ctx.applicationContext
        val st = _state.value
        if (st != null && (st.info.card.id != info.card.id || st.phase != CallPhase.Ringing)) {
            Log.i(TAG, "accept ignored: ${st.info.card.id} is ${st.phase}")
            return
        }
        settled.add(info.card.id)
        ringTimeout?.cancel()
        Notifications.cancel(app, RING_NOTIFICATION_ID)
        resolved.value = false
        set(CallState(info, CallPhase.Connecting, transcriptFrom = KeplerSession.transcript.value.size))
        ContextCompat.startForegroundService(app, CallService.intent(app, info))
        callJob = scope.launch { converse(app, info) }
    }

    fun hangUp() {
        callJob?.cancel()
    }

    private suspend fun converse(app: Context, info: CallInfo) {
        var reason = app.getString(R.string.call_end_hung_up)
        val audio = app.getSystemService(AudioManager::class.java)
        val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .build()
        audio.requestAudioFocus(focus)
        val watch = scope.launch { watchCard(info) }
        try {
            // A question from another Kepler: taking its call makes it the active one (the deck watches its card).
            info.server?.let { Keplers.activate(app, it) }
            val cfg = Server.config(app)
            // The server's call fast path: it speaks the card itself (no LLM) and answers on this chat.
            val chatId = "dashboard:call:${info.card.id}"
            // The assistant speaks first: "call:start" makes the server read the card out.
            phase(CallPhase.Connecting)
            speak(app, KeplerSession.textQuestion(cfg, "call:start", chatId), echo = false)
                ?.let { reason = app.getString(R.string.call_end_unreachable, it); return }
            while (true) {
                if (resolved.value) { reason = app.getString(R.string.call_end_answered); return }
                phase(CallPhase.Listening)
                val file = listen(app)
                if (file == null) {
                    reason = app.getString(if (resolved.value) R.string.call_end_answered else R.string.call_end_silence)
                    return
                }
                phase(CallPhase.Assistant)
                val error = try {
                    speak(app, KeplerSession.audioQuestion(cfg, file, chatId), echo = true)
                } finally {
                    file.delete()
                }
                if (error != null) { reason = app.getString(R.string.call_end_error, error); return }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "call failed", e)
            reason = app.getString(R.string.call_end_failed, e.message ?: e.javaClass.simpleName)
        } finally {
            watch.cancel()
            audio.abandonAudioFocusRequest(focus)
            app.stopService(Intent(app, CallService::class.java))
            Notifications.cancel(app, RING_NOTIFICATION_ID)
            // Nothing is lost: an unanswered question stays as a notification.
            if (!resolved.value) Notifications.postCard(app, info.title, info.message, info.card, info.server)
            end(info, reason)
        }
    }

    private fun phase(p: CallPhase) {
        _state.value?.let { set(it.copy(phase = p)) }
    }

    private fun end(info: CallInfo, reason: String) {
        Log.i(TAG, "call ${info.card.id} ended: $reason")
        val ended = (_state.value ?: CallState(info, CallPhase.Ended)).copy(phase = CallPhase.Ended, endReason = reason)
        set(ended)
        scope.launch {
            delay(ENDED_SHOWN_MS)
            if (_state.value === ended) set(null)
        }
    }

    /**
     * Plays one streamed answer through the app's answer pipeline (subtitles,
     * transcript, level) and returns its error, or null when it went through.
     */
    private suspend fun speak(ctx: Context, events: Flow<VoiceStreamEvent>, echo: Boolean): String? {
        var error: String? = null
        KeplerSession.playAnswer(
            ctx,
            events
                .onEach { if (it is VoiceStreamEvent.Error) error = it.message }
                .onCompletion { cause -> if (cause != null && cause !is CancellationException) error = cause.message ?: cause.javaClass.simpleName },
            echoTranscript = echo,
        )
        return error
    }

    /** Hands-free turn: VAD recordings until the owner says something, the card resolves, or 60 s pass. */
    private suspend fun listen(ctx: Context): File? {
        Haptics.tick(ctx)
        val since = SystemClock.elapsedRealtime()
        while (SystemClock.elapsedRealtime() - since < SILENCE_END_MS) {
            if (resolved.value) return null
            val started = SystemClock.elapsedRealtime()
            val file = PcmVadRecorder(ctx) { rms -> LevelMeter.publish(LevelMeter.fromPcm(rms)) }.record()
            if (file != null) return file
            if (SystemClock.elapsedRealtime() - started < MIC_FAIL_MS) throw IllegalStateException("microphone unavailable")
        }
        return null
    }

    /**
     * Polls the deck every 5 s: the call ends (after the reply that
     * is playing) once the card is no longer open. A card the snapshot has not
     * shown yet counts as open.
     */
    private suspend fun watchCard(info: CallInfo) {
        val key = DeckStore.commandKey("answer", info.card.id)
        var seenOpen = false
        while (!resolved.value) {
            DeckStore.refresh()
            val card = DeckStore.view.value.snapshot?.sessions
                ?.firstNotNullOfOrNull { s -> s.card?.takeIf { it.id == info.card.id } }
            val answeredHere = DeckStore.commands.value[key]?.status == DeckCommandStatus.Done
            when {
                answeredHere -> resolved.value = true
                card?.status == "open" -> seenOpen = true
                card != null -> resolved.value = true
                seenOpen -> resolved.value = true
            }
            if (!resolved.value) delay(CARD_POLL_MS)
        }
        Log.i(TAG, "card ${info.card.id} resolved")
    }

    private fun person(info: CallInfo): Person = Person.Builder().setName(info.caller).setImportant(true).build()

    private fun ringNotification(ctx: Context, info: CallInfo): Notification {
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val screen = PendingIntent.getActivity(ctx, RING_NOTIFICATION_ID, CallActivity.intent(ctx, info, accept = false), flags)
        val accept = PendingIntent.getActivity(ctx, RING_NOTIFICATION_ID + 1, CallActivity.intent(ctx, info, accept = true), flags)
        val decline = PendingIntent.getBroadcast(
            ctx, RING_NOTIFICATION_ID, CallActionReceiver.intent(ctx, CallActionReceiver.ACTION_DECLINE, info), flags,
        )
        // Sent when the system times the ring out (not on the app's own cancel): a missed call.
        val missed = PendingIntent.getBroadcast(
            ctx, RING_NOTIFICATION_ID + 1, CallActionReceiver.intent(ctx, CallActionReceiver.ACTION_DECLINE, info), flags,
        )
        return NotificationCompat.Builder(ctx, Notifications.CALL_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.sym_call_incoming)
            .setContentTitle(info.caller)
            .setContentText(info.card.question)
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(person(info), decline, accept))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setContentIntent(screen)
            .setFullScreenIntent(screen, true)
            .setTimeoutAfter(RING_MS)
            .setDeleteIntent(missed)
            .build()
            .apply { this.flags = this.flags or Notification.FLAG_INSISTENT }   // the ringtone loops until answered
    }

    fun ongoingNotification(ctx: Context, info: CallInfo): Notification {
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val screen = PendingIntent.getActivity(ctx, ONGOING_NOTIFICATION_ID, CallActivity.intent(ctx, info, accept = false), flags)
        val hangUp = PendingIntent.getBroadcast(
            ctx, ONGOING_NOTIFICATION_ID, CallActionReceiver.intent(ctx, CallActionReceiver.ACTION_HANG_UP, info), flags,
        )
        return NotificationCompat.Builder(ctx, Notifications.CALL_ONGOING_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.sym_action_call)
            .setContentTitle(info.caller)
            .setContentText(info.card.question)
            .setStyle(NotificationCompat.CallStyle.forOngoingCall(person(info), hangUp))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setUsesChronometer(true)
            .setContentIntent(screen)
            .build()
    }
}

/** Holds the microphone while a call runs, so the dialogue keeps hearing the owner with the screen off. */
class CallService : Service() {
    companion object {
        private const val EXTRA_CALL = "dev.kepler.android.CALL"

        fun intent(ctx: Context, info: CallInfo): Intent =
            Intent(ctx, CallService::class.java).putExtra(EXTRA_CALL, info.toJson())
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val raw = requireNotNull(intent?.getStringExtra(EXTRA_CALL)) { "CallService started without a call" }
        val notif = KeplerCall.ongoingNotification(this, CallInfo.fromJson(raw))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(KeplerCall.ONGOING_NOTIFICATION_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        } else {
            startForeground(KeplerCall.ONGOING_NOTIFICATION_ID, notif)
        }
        // The call may have ended before the service came up.
        if (!KeplerCall.micHeld.value) stopSelf()
        return START_NOT_STICKY
    }
}

/** Decline on the ringing notification, hang-up on the ongoing one. */
class CallActionReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_DECLINE = "dev.kepler.android.CALL_DECLINE"
        const val ACTION_HANG_UP = "dev.kepler.android.CALL_HANG_UP"
        private const val EXTRA_CALL = "dev.kepler.android.CALL"

        fun intent(ctx: Context, action: String, info: CallInfo): Intent =
            Intent(ctx, CallActionReceiver::class.java).setAction(action).putExtra(EXTRA_CALL, info.toJson())
    }

    override fun onReceive(context: Context, intent: Intent) {
        val info = CallInfo.fromJson(requireNotNull(intent.getStringExtra(EXTRA_CALL)) { "call action without a call" })
        when (intent.action) {
            ACTION_DECLINE -> KeplerCall.decline(context, info)
            ACTION_HANG_UP -> KeplerCall.hangUp()

            else -> error("unknown call action ${intent.action}")
        }
    }
}
