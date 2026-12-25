package dev.kepler.android

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaDataSource
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Base64
import android.util.Log
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import java.util.concurrent.CopyOnWriteArrayList

/**
 * A session's voice on this device (the orbit page's headset, media/voice.js). The page does the talking: this keeps it
 * running with the screen off or another app in front — a foreground service holds the process and the CPU, and the orbit
 * does not pause its WebView (OrbitWeb.pace) — and lends it the microphone for hands-free, which a page over plain http
 * may not open: 16 kHz mono as it comes, handed to the page that listens. The voice is played here too ([SessionSound]):
 * only what plays as a call does the phone take out of the microphone. The pages of several Keplers each have a [Seat]:
 * one session of each speaks, one after the other, and one of them has the microphone.
 */
object SessionVoice {
    enum class Mode { Off, Talk, Hands }

    /** One orbit page's part in it: [page] runs a script in it (OrbitWeb). */
    class Seat internal constructor(internal val page: (String) -> Unit) {
        @Volatile var mode = Mode.Off
            internal set
        internal var title = ""
        /** What it says is not at its end yet: it keeps its turn over a longer pause. */
        internal var more = false
    }

    // The pages whose voice is on, in the order they came.
    private val seats = CopyOnWriteArrayList<Seat>()
    private val ear get() = seats.firstOrNull { it.mode == Mode.Hands }

    val mode get() = seats.maxOfOrNull { it.mode } ?: Mode.Off

    /** Hands-free has the microphone: the wake word waits. */
    val listening get() = mode == Mode.Hands

    /** The voice comes out of the loudspeaker while the microphone listens: it plays as a call (Loudspeaker). */
    @Volatile internal var call = false

    /** What a page asks for: "talk", "hands" or "" (off); [title] is its session's. */
    fun set(ctx: Context, seat: Seat, wanted: String, title: String) {
        val on = mode != Mode.Off
        val want = when (wanted) { "talk" -> Mode.Talk; "hands" -> Mode.Hands; else -> Mode.Off }
        // One microphone: the page that listened so far hears that it is gone, its voice stays on.
        if (want == Mode.Hands) ear?.takeIf { it !== seat }?.let { it.mode = Mode.Talk; it.deaf(ctx.getString(R.string.session_voice_elsewhere)) }
        seat.mode = want
        seat.title = title
        if (want == Mode.Off) seats.remove(seat) else seats.addIfAbsent(seat)
        if (mode == Mode.Off && !on) return
        val i = Intent(ctx, SessionVoiceService::class.java).putExtra(SessionVoiceService.EXTRA_TITLE, seats.joinToString(" · ") { it.title })
        try {
            // Off goes through the service too: stopped before it said it is in the foreground, Android ends the app.
            if (on) ctx.startService(i) else ctx.startForegroundService(i)
        } catch (e: Exception) {
            // Android starts a microphone's service only with the app in front.
            failed(e.message ?: e.javaClass.simpleName)
        }
    }

    private fun Seat.deaf(why: String) = page("window.keplerOrbit && keplerOrbit.audio(null, ${JsonPrimitive(why)})")
    internal fun failed(why: String) {
        Log.w("SessionVoice", "stopped: $why")
        (ear?.let(::listOf) ?: seats).forEach { it.deaf(why) }
    }
    internal fun heard(pcm: ByteArray) = ear?.page?.invoke("window.keplerOrbit && keplerOrbit.audio('${Base64.encodeToString(pcm, Base64.NO_WRAP)}')")
    /** [speaker]'s voice sounds now (null: none): the page that listens takes what it hears for it. */
    internal fun over(speaker: Seat?) = ear?.let { it.page("window.keplerOrbit && keplerOrbit.voiceOver && keplerOrbit.voiceOver(${speaker != null && speaker !== it})") }
    /** The notification's button: every page switches its voice off, and with the last this ends. */
    internal fun off() = seats.forEach { it.page("window.keplerOrbit && keplerOrbit.voiceOff()") }
}

/**
 * Whose turn it is to speak: one after the other in the order they asked, each until it leaves; [hush]ed nobody begins.
 * [start] begins the one whose turn it is.
 */
internal class Turns<T : Any>(private val start: (T) -> Unit) {
    private val waiting = LinkedHashSet<T>()
    private var hushed = false
    var speaker: T? = null
        private set

    fun ask(who: T) {
        waiting.add(who)
        if (speaker == who && !hushed) begin(who) else next()
    }

    fun leave(who: T) {
        waiting.remove(who)
        if (speaker == who) speaker = null
        next()
    }

    fun hush(on: Boolean) {
        hushed = on
        val s = speaker
        if (!on && s != null && s in waiting) begin(s) else next()
    }

    private fun next() { if (speaker == null && !hushed) waiting.firstOrNull()?.let(::begin) }

    private fun begin(who: T) {
        waiting.remove(who)
        speaker = who
        start(who)
    }
}

/**
 * The sessions' voices, a sentence at a time as their pages order it (main thread): load, play, pause, volume. A page
 * whose turn it is keeps it over the gaps between its sentences ([GAP_MS]), and while it has more to say even while the
 * next one is still being written ([MORE_MS]); another's sentence waits that long.
 */
object SessionSound {
    private const val GAP_MS = 1200L
    private const val MORE_MS = 10_000L
    /** A player says it is done while its last sound is still on the way out (Bluetooth: a quarter of a second): let go only then. */
    internal const val DRAIN_MS = 500L
    private val main = Handler(Looper.getMainLooper())
    private val players = HashMap<SessionVoice.Seat, MediaPlayer>()
    private val following = HashMap<SessionVoice.Seat, MediaPlayer>() // begins the moment the one that plays is over
    private val over = HashSet<SessionVoice.Seat>() // whose last sentence is over, with none that followed
    private val turns = Turns(::begin)
    private var volume = 1f
    private var hushed: MediaPlayer? = null // held back while the owner speaks
    private var app: Context? = null
    // Music pauses while they speak, over the gaps too.
    private var focus: Pair<AudioManager, AudioFocusRequest>? = null
    private val turnOver = Runnable {
        turns.speaker?.let(turns::leave)
        if (turns.speaker != null) return@Runnable
        SessionVoice.over(null)
        focus?.let { (audio, f) -> audio.abandonAudioFocusRequest(f) }
        focus = null
    }

    fun order(ctx: Context, seat: SessionVoice.Seat, action: String, data: String) {
        app = ctx
        try {
            when (action) {
                "load" -> load(seat, Base64.decode(data, Base64.DEFAULT))
                // Ordered as the one before it ended: the page counts on it to be heard.
                "next" -> if (seat in over || players[seat] == null) { load(seat, Base64.decode(data, Base64.DEFAULT)); turns.ask(seat) }
                    else follow(seat, player(seat, Base64.decode(data, Base64.DEFAULT)))
                "play" -> turns.ask(seat)
                "pause" -> { follow(seat, null); if (turns.speaker === seat) { players[seat]?.takeIf { it.isPlaying }?.pause(); rest() } else turns.leave(seat) }
                // Lowered under the owner's words, by the page that hears them: every voice.
                "volume" -> { volume = data.toFloat(); (players.values + following.values).forEach { it.setVolume(volume, volume) } }
                else -> error("no sound order \"$action\"")
            }
        } catch (e: Exception) {
            Log.w("SessionVoice", "sound $action", e)
            ended(seat, e.message ?: e.javaClass.simpleName)
        }
    }

    /** [seat] has more to say after the sentence it plays, or no more. */
    fun more(seat: SessionVoice.Seat, on: Boolean) {
        seat.more = on
        if (turns.speaker === seat && players[seat]?.isPlaying != true) rest()
    }

    /** The owner speaks to [seat]'s session: the others' voices wait until they have finished. */
    fun hush(seat: SessionVoice.Seat, on: Boolean) {
        if (on) turns.speaker?.takeIf { it !== seat }?.let { players[it] }?.takeIf { it.isPlaying }?.let { it.pause(); hushed = it }
        else hushed?.let { p -> hushed = null; if (p in players.values) p.start() }
        turns.hush(on)
    }

    /** [seat]'s page is gone. */
    fun drop(seat: SessionVoice.Seat) {
        follow(seat, null)
        players.remove(seat)?.release()
        seat.more = false
        if (turns.speaker === seat) rest() else turns.leave(seat)
    }

    private fun ended(seat: SessionVoice.Seat, error: String?) = seat.page("window.keplerOrbit && keplerOrbit.voiceEnded(${JsonPrimitive(error)})")

    private fun begin(seat: SessionVoice.Seat) {
        main.removeCallbacks(turnOver)
        hold()
        SessionVoice.over(seat)
        players[seat]?.start()
    }

    private fun load(seat: SessionVoice.Seat, data: ByteArray) {
        follow(seat, null)
        over.remove(seat)
        players.remove(seat)?.let(::letGo)
        players[seat] = player(seat, data)
    }

    private fun letGo(p: MediaPlayer) { runCatching { if (p.isPlaying) p.pause() }; main.postDelayed({ p.release() }, DRAIN_MS) }

    /** [next] begins without a gap when [seat]'s sentence is over; null: nothing does. */
    private fun follow(seat: SessionVoice.Seat, next: MediaPlayer?) {
        val old = if (next == null) following.remove(seat) else following.put(seat, next)
        if (old == null && next == null) return
        runCatching { players[seat]?.setNextMediaPlayer(next) }
        old?.release()
    }

    private fun done(seat: SessionVoice.Seat, error: String? = null) {
        val next = following.remove(seat)
        if (next == null) { over.add(seat); rest() } else { players.put(seat, next)?.let(::letGo); if (error != null) next.start() }
        ended(seat, error)
    }

    private fun player(seat: SessionVoice.Seat, data: ByteArray): MediaPlayer {
        val bytes = if (SessionVoice.call) CallSound.clearer(data) else data
        return MediaPlayer().apply {
            setAudioAttributes(attributes())
            setDataSource(object : MediaDataSource() {
                override fun getSize() = bytes.size.toLong()
                override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
                    if (position >= bytes.size) return -1
                    val n = minOf(size, bytes.size - position.toInt())
                    bytes.copyInto(buffer, offset, position.toInt(), position.toInt() + n)
                    return n
                }
                override fun close() {}
            })
            setVolume(volume, volume)
            setOnCompletionListener { done(seat) }
            setOnErrorListener { _, what, extra -> done(seat, "the phone could not play it ($what/$extra)"); true }
            prepare()
        }
    }

    private fun attributes() = AudioAttributes.Builder()
        .setUsage(if (SessionVoice.call) AudioAttributes.USAGE_VOICE_COMMUNICATION else AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()

    private fun hold() {
        if (focus != null) return
        val audio = app!!.getSystemService(AudioManager::class.java)
        val f = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(attributes()).setOnAudioFocusChangeListener { }.build()
        audio.requestAudioFocus(f)
        focus = audio to f
    }

    private fun rest() { main.removeCallbacks(turnOver); main.postDelayed(turnOver, if (turns.speaker?.more == true) MORE_MS else GAP_MS) }
}

class SessionVoiceService : Service() {
    companion object {
        const val EXTRA_TITLE = "title"
        const val NOTIFICATION_ID = 1004
        private const val RATE = 16000
        private const val CHUNK = 2048 // samples: 128 ms
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var mic: Job? = null
    private var awake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    @SuppressLint("WakelockTimeout") // as long as the owner talks with the session; onDestroy lets it go
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        Notifications.ensureChannels(this)
        val hands = SessionVoice.listening
        val n = notification(intent?.getStringExtra(EXTRA_TITLE).orEmpty(), hands)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK or (if (hands) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0))
            } else {
                startForeground(NOTIFICATION_ID, n)
            }
        } catch (e: Exception) {
            SessionVoice.failed(e.message ?: e.javaClass.simpleName)
            stopSelf()
            return START_NOT_STICKY
        }
        if (SessionVoice.mode == SessionVoice.Mode.Off) { stopSelf(startId); return START_NOT_STICKY }
        if (awake == null) awake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "kepler:session-voice").apply { acquire() }
        if (!hands) { mic?.cancel(); mic = null }
        else if (mic?.isActive != true) mic = scope.launch { listen() }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        scope.cancel()
        awake?.release()
        super.onDestroy()
    }

    @SuppressLint("MissingPermission") // without it the recorder does not initialize, said below
    private fun CoroutineScope.listen() {
        val size = maxOf(AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), CHUNK * 8)
        var record: AudioRecord? = null
        var echo: AcousticEchoCanceler? = null
        val loud = Loudspeaker(getSystemService(AudioManager::class.java))
        try {
            loud.open()
            val r = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, size)
            record = r
            check(r.state == AudioRecord.STATE_INITIALIZED) { getString(R.string.dictation_no_mic) }
            echo = AcousticEchoCanceler.create(r.audioSessionId)?.apply { enabled = true }
            Log.i("SessionVoice", "listening, echo canceller ${echo?.enabled}")
            r.startRecording()
            val chunk = ByteArray(CHUNK * 2)
            while (isActive) {
                val n = r.read(chunk, 0, chunk.size, AudioRecord.READ_BLOCKING)
                if (n < 0) error("the microphone broke off ($n)")
                // Another conversation of the app's — the assistant's answer, a call — is not for the session.
                if (KeplerSession.busy || KeplerCall.micHeld.value) chunk.fill(0)
                SessionVoice.heard(chunk.copyOf(n))
            }
        } catch (e: Exception) {
            if (isActive) SessionVoice.failed(e.message ?: e.javaClass.simpleName)
        } finally {
            loud.close()
            echo?.release()
            record?.release()
        }
    }

    private fun notification(title: String, hands: Boolean) =
        NotificationCompat.Builder(this, Notifications.ANSWER_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_tile_kepler)
            .setContentTitle(getString(if (hands) R.string.session_voice_hands else R.string.session_voice_talk))
            .setContentText(title)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(PendingIntent.getActivity(this, NOTIFICATION_ID, MainActivity.openIntent(this), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            .addAction(0, getString(R.string.session_voice_off), PendingIntent.getBroadcast(this, NOTIFICATION_ID, Intent(this, SessionVoiceOffReceiver::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            .build()
}

/**
 * The voice over the loudspeaker while the microphone listens: the phone takes it out of the microphone only in its call
 * mode (an S25 left the whole sentence in otherwise). With headphones there is no echo, and they keep their own sound.
 */
private class Loudspeaker(private val audio: AudioManager) {
    private val changes = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) = route()
        override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) = route()
    }
    private var on = false
    private var closed = false

    fun open() { route(); audio.registerAudioDeviceCallback(changes, null) }

    fun close() { audio.unregisterAudioDeviceCallback(changes); call(false); closed = true }

    private fun route() = call(audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).none { it.type in HEADPHONES })

    @Synchronized private fun call(want: Boolean) {
        if (want == on || closed) return
        on = want
        SessionVoice.call = want
        audio.mode = if (want) AudioManager.MODE_IN_COMMUNICATION else AudioManager.MODE_NORMAL
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            if (want) audio.availableCommunicationDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }?.let(audio::setCommunicationDevice)
            else audio.clearCommunicationDevice()
        } else {
            @Suppress("DEPRECATION")
            audio.isSpeakerphoneOn = want
        }
        Log.i("SessionVoice", "call mode $want, mode ${audio.mode}")
    }

    private companion object {
        val HEADPHONES = setOf(
            AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_HEARING_AID,
            AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET,
        )
    }
}

/** The notification's button: the pages switch their session's voice off, and with it this. */
class SessionVoiceOffReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        SessionVoice.off()
    }
}
