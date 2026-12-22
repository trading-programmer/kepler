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

/**
 * A session's voice on this device (the orbit page's headset, media/voice.js). The page does the talking: this keeps it
 * running with the screen off or another app in front — a foreground service holds the process and the CPU, and the orbit
 * does not pause its WebView (OrbitWeb.pace) — and lends it the microphone for hands-free, which a page over plain http
 * may not open: 16 kHz mono as it comes, handed to [page]. The voice is played here too ([SessionSound]): only what plays
 * as a call does the phone take out of the microphone.
 */
object SessionVoice {
    enum class Mode { Off, Talk, Hands }

    @Volatile var mode = Mode.Off
        private set

    /** Hands-free has the microphone: the wake word waits. */
    val listening get() = mode == Mode.Hands

    /** The voice comes out of the loudspeaker while the microphone listens: it plays as a call (Loudspeaker). */
    @Volatile internal var call = false

    /** The orbit page: a script to run in it (OrbitWeb). */
    @Volatile internal var page: ((String) -> Unit)? = null

    /** What the page asks for: "talk", "hands" or "" (off); [title] is the session's. */
    fun set(ctx: Context, wanted: String, title: String) {
        val on = mode != Mode.Off
        mode = when (wanted) { "talk" -> Mode.Talk; "hands" -> Mode.Hands; else -> Mode.Off }
        val i = Intent(ctx, SessionVoiceService::class.java).putExtra(SessionVoiceService.EXTRA_TITLE, title)
        if (mode == Mode.Off && !on) return
        try {
            // Off goes through the service too: stopped before it said it is in the foreground, Android ends the app.
            if (on) ctx.startService(i) else ctx.startForegroundService(i)
        } catch (e: Exception) {
            // Android starts a microphone's service only with the app in front.
            failed(e.message ?: e.javaClass.simpleName)
        }
    }

    internal fun failed(why: String) {
        Log.w("SessionVoice", "stopped: $why")
        page?.invoke("window.keplerOrbit && keplerOrbit.audio(null, ${kotlinx.serialization.json.JsonPrimitive(why)})")
    }
    internal fun heard(pcm: ByteArray) = page?.invoke("window.keplerOrbit && keplerOrbit.audio('${Base64.encodeToString(pcm, Base64.NO_WRAP)}')")
    internal fun ended(error: String?) = page?.invoke("window.keplerOrbit && keplerOrbit.voiceEnded(${kotlinx.serialization.json.JsonPrimitive(error)})")
    internal fun off() = page?.invoke("window.keplerOrbit && keplerOrbit.voiceOff()")
}

/** The session's voice, a sentence at a time as the page orders it (main thread): load, play, pause, volume. */
object SessionSound {
    private val main = Handler(Looper.getMainLooper())
    private var player: MediaPlayer? = null
    private var volume = 1f
    // Music pauses while it speaks, over the gaps between its sentences too.
    private var focus: Pair<AudioManager, AudioFocusRequest>? = null
    private val quiet = Runnable { focus?.let { (audio, f) -> audio.abandonAudioFocusRequest(f) }; focus = null }

    fun order(ctx: Context, action: String, data: String) {
        try {
            when (action) {
                "load" -> load(Base64.decode(data, Base64.DEFAULT))
                "play" -> { hold(ctx); player?.start() }
                "pause" -> { player?.takeIf { it.isPlaying }?.pause(); rest() }
                "volume" -> { volume = data.toFloat(); player?.setVolume(volume, volume) }
                else -> error("no sound order \"$action\"")
            }
        } catch (e: Exception) {
            Log.w("SessionVoice", "sound $action", e)
            SessionVoice.ended(e.message ?: e.javaClass.simpleName)
        }
    }

    fun stop() { player?.release(); player = null; rest() }

    private fun load(data: ByteArray) {
        val bytes = if (SessionVoice.call) CallSound.clearer(data) else data
        player?.release()
        player = MediaPlayer().apply {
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
            setOnCompletionListener { rest(); SessionVoice.ended(null) }
            setOnErrorListener { _, what, extra -> rest(); SessionVoice.ended("the phone could not play it ($what/$extra)"); true }
            prepare()
        }
    }

    private fun attributes() = AudioAttributes.Builder()
        .setUsage(if (SessionVoice.call) AudioAttributes.USAGE_VOICE_COMMUNICATION else AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()

    private fun hold(ctx: Context) {
        main.removeCallbacks(quiet)
        if (focus != null) return
        val audio = ctx.getSystemService(AudioManager::class.java)
        val f = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(attributes()).setOnAudioFocusChangeListener { }.build()
        audio.requestAudioFocus(f)
        focus = audio to f
    }

    private fun rest() { main.removeCallbacks(quiet); main.postDelayed(quiet, 1500) }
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

/** The notification's button: the page switches the session's voice off, and with it this. */
class SessionVoiceOffReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (SessionVoice.off() == null) SessionVoice.set(context, "", "")
    }
}
