package dev.kepler.android

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import android.util.Base64 as AndroidBase64

sealed class WakeState {
    object Stopped : WakeState()
    object Listening : WakeState()
    object Recording : WakeState()
    object Processing : WakeState()
    object Playing : WakeState()
    object Paused : WakeState()   // phone-local do-not-disturb — mic released
    data class Error(val msg: String) : WakeState()
}

class WakeWordService : LifecycleService() {

    companion object {
        private const val TAG = "WakeWordService"
        const val CHANNEL_ID = "kepler_wake"
        const val NOTIFICATION_ID = 1001
        const val ACTION_START = "dev.kepler.android.START_WAKE"
        const val ACTION_STOP = "dev.kepler.android.STOP_WAKE"
        const val ACTION_TRIGGER = "dev.kepler.android.TRIGGER_WAKE"
        const val ACTION_TEST = "dev.kepler.android.TEST_WAKE"
        private const val EXTRA_MANUAL = "dev.kepler.android.MANUAL"
        private const val EXTRA_TEST_MODE = "dev.kepler.android.TEST_MODE"

        private const val WAKE_THRESHOLD = 0.5f
        private const val COOLDOWN_AFTER_REPLY_MS = 500L


        private val _state = MutableStateFlow<WakeState>(WakeState.Stopped)
        val state: StateFlow<WakeState> = _state.asStateFlow()

        /** True while the wake loop runs — it owns the mic, so UI listen requests go through [trigger]. */
        @Volatile var isRunning = false
            private set

        fun start(ctx: Context) {
            val i = Intent(ctx, WakeWordService::class.java).setAction(ACTION_START)
            ctx.startForegroundService(i)
        }

        fun stop(ctx: Context) {
            val i = Intent(ctx, WakeWordService::class.java).setAction(ACTION_STOP)
            ctx.startService(i)
        }

        /** The wake-word test (WakeTest): every imported word side by side, counted only — no beep, no recording. */
        fun startTest(ctx: Context, mode: WakeTest.Mode) {
            val i = Intent(ctx, WakeWordService::class.java).setAction(ACTION_TEST).putExtra(EXTRA_TEST_MODE, mode.name)
            ctx.startForegroundService(i)
        }

        /**
         * Starts a command recording right away, as if the wake word had fired.
         * [manual]: the mic button's turn — recorded until the owner taps again, no VAD.
         */
        fun trigger(ctx: Context, manual: Boolean = false) {
            val i = Intent(ctx, WakeWordService::class.java).setAction(ACTION_TRIGGER)
            i.putExtra(EXTRA_MANUAL, manual)
            ctx.startService(i)
        }
    }

    /** Someone else has the microphone: a call, or a session's hands-free. */
    private val micTaken get() = KeplerCall.micHeld.value || SessionVoice.listening

    private enum class WakeResult { Wake, Manual, Paused, Stopped }

    private var mainJob: Job? = null
    private var detector: WakeWordDetector? = null
    // Each word's voice check (WakeVerifier), where one was taught; in the detector's word order.
    private var verifiers: List<WakeVerifier?> = emptyList()
    private var audioRecord: AudioRecord? = null
    private var mediaPlayer: MediaPlayer? = null
    private val manualTrigger = AtomicBoolean(false)
    // The next manual command is the mic button's: until the next tap.
    private val manualTalk = AtomicBoolean(false)
    // The wake-word test under way, or null: the listener answers to the chosen word.
    @Volatile private var testMode: WakeTest.Mode? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        when (intent?.action) {
            ACTION_STOP -> {
                stopEverything()
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_TEST -> {
                stopEverything()
                testMode = WakeTest.Mode.valueOf(intent.getStringExtra(EXTRA_TEST_MODE) ?: error("no test mode"))
            }
            ACTION_START -> if (testMode != null) stopEverything()
            ACTION_TRIGGER -> {
                // Only between cycles — a tap during a reply must not queue another recording.
                val s = _state.value
                if (s is WakeState.Listening || s is WakeState.Paused) {
                    manualTalk.set(intent.getBooleanExtra(EXTRA_MANUAL, false))
                    manualTrigger.set(true)
                }
            }
        }
        ensureForeground()
        if (mainJob == null || mainJob?.isActive != true) {
            mainJob = lifecycleScope.launch(Dispatchers.IO) { runLoop() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        stopEverything()
        super.onDestroy()
    }

    private fun ensureForeground() {
        createChannelIfNeeded()
        val stopIntent = Intent(this, WakeWordService::class.java).setAction(ACTION_STOP)
        val stopPending = PendingIntent.getService(
            this, 0, stopIntent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val notif = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(getString(R.string.wake_notif_title))
            .setContentText(getString(if (testMode != null) R.string.wake_notif_test else R.string.wake_notif_text))
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .addAction(0, getString(R.string.stop), stopPending)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        } else {
            startForeground(NOTIFICATION_ID, notif)
        }
    }

    private fun createChannelIfNeeded() {
        val mgr = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        if (mgr.getNotificationChannel(CHANNEL_ID) != null) return
        val ch = NotificationChannel(
            CHANNEL_ID, getString(R.string.channel_wake),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = getString(R.string.channel_wake_desc)
            setShowBadge(false)
        }
        mgr.createNotificationChannel(ch)
    }

    private suspend fun runLoop() {
        val cfg = Settings.server(this@WakeWordService).first()
        if (cfg == null) {
            _state.value = WakeState.Error(getString(R.string.wake_no_server))
            return
        }
        val imported = WakeModels.words.value
        val words = if (testMode != null) imported else {
            val chosen = Settings.wakeWord(this@WakeWordService).first() ?: imported.firstOrNull()
            if (chosen == null || chosen !in imported) {
                _state.value = WakeState.Error(getString(R.string.wake_word_missing, chosen.orEmpty()))
                return
            }
            listOf(chosen)
        }
        try {
            detector = WakeWordDetector(this@WakeWordService, words)
            verifiers = words.map { WakeVerifier.load(this@WakeWordService, it) }
            testMode?.let { WakeTest.begin(it, words, WakeTest.battery(this@WakeWordService), voiced = verifiers.map { v -> v != null }) }
        } catch (e: Exception) {
            Log.e(TAG, "detector init failed", e)
            _state.value = WakeState.Error(getString(R.string.wake_model_failed, e.message.orEmpty()))
            return
        }
        isRunning = true

        while (lifecycleScope.isActive) {
            if (micTaken) {
                // It is theirs until they end.
                while (lifecycleScope.isActive && micTaken) delay(300)
                continue
            }
            if (PhoneDnd.on.value && !manualTrigger.get()) {
                // Phone-local do-not-disturb: mic released until it ends or the owner asks explicitly.
                _state.value = WakeState.Paused
                while (lifecycleScope.isActive && PhoneDnd.on.value && !manualTrigger.get()) delay(300)
                continue
            }

            val result = try {
                listenForWake()
            } catch (e: Exception) {
                Log.e(TAG, "wake loop error", e)
                _state.value = WakeState.Error(e.message ?: "wake-loop")
                delay(1000)
                continue
            }

            when (result) {
                WakeResult.Stopped -> break
                WakeResult.Paused -> continue
                WakeResult.Wake, WakeResult.Manual -> Unit
            }
            val untilTapped = result == WakeResult.Manual && manualTalk.getAndSet(false)

            try {
                KeplerSession.setPhase(Phase.Listening)
                Haptics.tick(this@WakeWordService)
                // A tap already told the owner it's their turn — the tone is for the hands-free wake.
                if (result == WakeResult.Wake) playAck()
                val cmdFile = if (untilTapped) {
                    _state.value = WakeState.Recording
                    KeplerSession.recordUntilTapped(this@WakeWordService)
                } else {
                    recordCommandVad()
                }
                // Hands-free, the end of the question is heard too: a rising double tone, it went off; a low one, nothing
                // was heard. A tap ended the mic button's recording itself.
                if (!untilTapped) playEnd(sent = cmdFile != null)
                if (cmdFile == null) {
                    Log.d(TAG, "no speech captured, resuming listen")
                    KeplerSession.setPhase(Phase.Idle)
                } else {
                    runStreamedCycle(cmdFile, cfg)
                    cmdFile.delete()
                    followUps(cfg)
                }
            } catch (e: Exception) {
                Log.e(TAG, "command cycle error", e)
                _state.value = WakeState.Error(e.message ?: "cycle")
                KeplerSession.setPhase(Phase.Idle)
                delay(1500)
            }

            // Cooldown to avoid re-triggering on tail of playback
            delay(COOLDOWN_AFTER_REPLY_MS)
            detector?.reset()
        }

        isRunning = false
        _state.value = WakeState.Stopped
    }

    /**
     * Listens until the wake word fires (≥ WAKE_THRESHOLD), a manual trigger
     * arrives, phone-local DND switches on, or the loop is stopped externally.
     */
    private suspend fun listenForWake(): WakeResult {
        _state.value = WakeState.Listening

        val bufferSize = maxOf(
            AudioRecord.getMinBufferSize(
                WakeWordDetector.SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
            ),
            WakeWordDetector.CHUNK_SAMPLES * 4,
        )

        @Suppress("MissingPermission")
        val ar = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            WakeWordDetector.SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            bufferSize,
        )
        audioRecord = ar

        if (ar.state != AudioRecord.STATE_INITIALIZED) {
            ar.release()
            audioRecord = null
            throw IllegalStateException("AudioRecord init failed")
        }

        ar.startRecording()
        val chunk = ShortArray(WakeWordDetector.CHUNK_SAMPLES)
        try {
            while (lifecycleScope.isActive) {
                val n = ar.read(chunk, 0, chunk.size, AudioRecord.READ_BLOCKING)
                if (n < chunk.size) continue
                if (manualTrigger.getAndSet(false)) return WakeResult.Manual
                if (PhoneDnd.on.value || micTaken) return WakeResult.Paused
                if (KeplerSession.busy) {
                    // A UI-started turn is talking — do not wake on the assistant's own voice.
                    detector?.reset()
                    continue
                }
                val scores = detector?.process(chunk) ?: continue
                if (testMode != null) {
                    // The voice check where a word is up at all: the test counts both.
                    val window = if (scores.indices.any { scores[it] >= WakeTest.FLOOR && verifiers[it] != null }) detector?.window() else null
                    WakeTest.feed(scores, FloatArray(scores.size) { w -> if (window != null && scores[w] >= WakeTest.FLOOR) verifiers[w]?.score(window) ?: -1f else -1f })
                    continue
                }
                if (scores[0] >= WAKE_THRESHOLD) {
                    // A taught voice check has the last word: the word said, but by the owner?
                    val check = verifiers[0]
                    val window = detector?.window()
                    if (check != null && (window == null || !check.passes(window))) {
                        Log.d(TAG, "wake score=${scores[0]} refused by the voice check")
                        continue
                    }
                    Log.d(TAG, "wake fired score=${scores[0]}")
                    return WakeResult.Wake
                }
            }
            return WakeResult.Stopped
        } finally {
            try { ar.stop() } catch (_: Exception) {}
            ar.release()
            audioRecord = null
        }
    }

    // The wake word heard: a short neutral beep, then the recording starts.
    private suspend fun playAck() {
        _state.value = WakeState.Playing
        Cues.listening()
    }

    private fun playEnd(sent: Boolean) = Cues.ended(lifecycleScope, sent)

    // [waitMs]: how long speech may take to start — a follow-up waits while the owner thinks.
    private suspend fun recordCommandVad(waitMs: Long = PcmVadRecorder.PRE_SPEECH_TIMEOUT_MS): File? {
        _state.value = WakeState.Recording
        KeplerSession.recordingStarts()
        return PcmVadRecorder(this@WakeWordService, until = KeplerSession::finishRequested, waitMs = waitMs) { rms ->
            LevelMeter.publish(LevelMeter.fromPcm(rms))
        }.record()
    }

    // The answer asked something: the microphone opens again — up to half a minute for the owner to think and speak —,
    // as long as the answers keep asking. Nothing said: the low tone, and back to the wake word.
    private suspend fun followUps(cfg: ServerConfig) {
        while (lifecycleScope.isActive && KeplerSession.takeFollowUp() && !PhoneDnd.on.value && !micTaken) {
            KeplerSession.setPhase(Phase.Listening)
            playAck()
            val file = recordCommandVad(KeplerSession.FOLLOW_UP_WAIT_MS)
            playEnd(sent = file != null)
            if (file == null) {
                KeplerSession.setPhase(Phase.Idle)
                return
            }
            try { runStreamedCycle(file, cfg) } finally { file.delete() }
        }
    }

    // Transcript, subtitles, playback and level metering live in KeplerSession —
    // shared with the turns started from the app UI.
    private suspend fun runStreamedCycle(audioFile: File, cfg: ServerConfig) {
        _state.value = WakeState.Processing
        // What the composer holds goes along, as with the mic button.
        val attached = Composer.take()
        KeplerSession.playAnswer(this@WakeWordService, KeplerSession.audioQuestion(cfg, audioFile, attachments = attached), attachments = attached)
    }

    private suspend fun playBase64Mp3(b64: String) {
        _state.value = WakeState.Playing
        withContext(Dispatchers.IO) {
            try {
                val bytes = AndroidBase64.decode(b64, AndroidBase64.DEFAULT)
                val tmp = File(cacheDir, "wake_reply.mp3").apply { writeBytes(bytes) }
                mediaPlayer?.release()
                val mp = MediaPlayer()
                mediaPlayer = mp
                mp.setDataSource(tmp.absolutePath)
                mp.prepare()
                val done = kotlinx.coroutines.CompletableDeferred<Unit>()
                mp.setOnCompletionListener {
                    try { it.release() } catch (_: Exception) {}
                    if (mediaPlayer === it) mediaPlayer = null
                    done.complete(Unit)
                }
                mp.start()
                done.await()
            } catch (e: Exception) {
                Log.e(TAG, "playback error", e)
            }
        }
    }

    private fun stopEverything() {
        try { mainJob?.cancel() } catch (_: Exception) {}
        mainJob = null
        try { audioRecord?.stop() } catch (_: Exception) {}
        try { audioRecord?.release() } catch (_: Exception) {}
        audioRecord = null
        try { mediaPlayer?.release() } catch (_: Exception) {}
        mediaPlayer = null
        try { detector?.close() } catch (_: Exception) {}
        detector = null
        if (testMode != null) WakeTest.end()
        testMode = null
        isRunning = false
        manualTrigger.set(false)
        manualTalk.set(false)
        if (!KeplerSession.busy) KeplerSession.setPhase(Phase.Idle)
        _state.value = WakeState.Stopped
    }
}
