package dev.kepler.android

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.SystemClock
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.max
import android.util.Base64 as AndroidBase64

/** Whose turn it is — drives the avatar mode. */
enum class Phase { Idle, Listening, Thinking, Speaking }

data class SubtitleLine(val id: Long, val text: String, val startedAt: Long, val durationMs: Long)

/**
 * One turn of the conversation. While the assistant still speaks an answer it is [live]: [text] is what it
 * has said so far and [current] the sentence it says now; when the answer ends, [text] becomes the
 * whole answer (also the part it never spoke — stopped, or cut at a list).
 */
data class TranscriptEntry(
    val id: Long,
    val fromOwner: Boolean,
    val text: String,
    val live: Boolean = false,
    val current: String? = null,
    /** What the owner sent along (pictures shown, files named). */
    val attachments: List<Sent> = emptyList(),
    /** The assistant's steps on the way to this answer, as they happened. */
    val steps: List<Step> = emptyList(),
    /** The pictures the assistant showed with this answer. */
    val pictures: List<ChatPicture> = emptyList(),
)

/** One step the assistant took: the tool (as the server names it) and what it worked on. */
data class Step(val tool: String, val detail: String)

/**
 * App-wide conversation state shared by the activity, the wake-word service
 * and the avatar: the current phase, the sentences being spoken (subtitles)
 * and the session transcript. Turns started from the UI (a tap on the mic,
 * a typed question) run in [scope] here, so they outlive the activity and a
 * new turn replaces the previous one.
 */
object KeplerSession {
    private const val TAG = "KeplerSession"
    private const val SUBTITLE_LINES = 3
    private const val SUBTITLE_LINGER_MS = 2500L
    private const val ERROR_SHOW_MS = 6000L
    private const val ANNOUNCE_MIN_MS = 3500L
    private const val MS_PER_WORD = 330L
    private const val CALM_CHECK_MS = 300L
    // Tap to talk, tap again to send (no holding) — five minutes at most, and a tap-tap is nothing.
    private const val TALK_MAX_MS = 5 * 60_000L
    private const val TALK_MIN_MS = 700L

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var app: Context

    private val _phase = MutableStateFlow(Phase.Idle)
    val phase: StateFlow<Phase> = _phase.asStateFlow()

    private val _subtitles = MutableStateFlow<List<SubtitleLine>>(emptyList())
    val subtitles: StateFlow<List<SubtitleLine>> = _subtitles.asStateFlow()

    private val _transcript = MutableStateFlow<List<TranscriptEntry>>(emptyList())
    val transcript: StateFlow<List<TranscriptEntry>> = _transcript.asStateFlow()

    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error.asStateFlow()

    private val _online = MutableStateFlow(true)
    val online: StateFlow<Boolean> = _online.asStateFlow()

    /** True while MainActivity is started (visible). */
    private val _visible = MutableStateFlow(false)
    val visible: StateFlow<Boolean> = _visible.asStateFlow()

    private val _direct = MutableStateFlow(true)
    /** The header's switch: the owner's messages go straight to the server's assistant session, past its front desk. */
    val direct: StateFlow<Boolean> = _direct.asStateFlow()

    private val _quiet = MutableStateFlow(false)
    /** The header's speaker: off, the server speaks no answer of the owner's conversation (text only, no speech paid). */
    val quiet: StateFlow<Boolean> = _quiet.asStateFlow()

    fun setQuiet(on: Boolean) {
        _quiet.value = on
        scope.launch(Dispatchers.IO) { Settings.setQuiet(app, on) }
    }

    fun setDirect(on: Boolean) {
        _direct.value = on
        scope.launch(Dispatchers.IO) { Settings.setDirect(app, on) }
    }

    /** Debug builds only (DebugReceiver): forces the avatar mode. */
    val debugMode = MutableStateFlow<String?>(null)

    /** Debug builds only (DebugReceiver): questions are answered locally, nothing reaches the server. */
    @Volatile var dryRun = false

    private val activeTurns = AtomicInteger(0)

    /** True while a UI-started turn holds the mic or the speaker — the wake word stays deaf meanwhile. */
    val busy: Boolean get() = activeTurns.get() > 0

    private var turnJob: Job? = null
    // The answer playing now, whoever started it (a UI turn or the wake-word service): the stop button ends it.
    @Volatile private var answerJob: Job? = null
    // Mutes the answer playing now (interrupt): set while one plays.
    @Volatile private var silence: (() -> Unit)? = null
    private var subtitleClearJob: Job? = null
    private var errorClearJob: Job? = null
    @Volatile private var announcing = false
    // The last answer waits for the owner's reply (the server said so; not when it was muted or stopped): the
    // microphone opens again for a follow-up (followUp, WakeWordService).
    @Volatile private var replyAwaited = false

    /** How long an open follow-up waits for the owner to start speaking: a pause to think, as in a conversation. */
    const val FOLLOW_UP_WAIT_MS = 30_000L

    /** True once after an answer that waits for the owner's reply: the microphone opens again for it. */
    fun takeFollowUp(): Boolean = replyAwaited.also { replyAwaited = false }
    private val lineSeq = AtomicInteger(0)
    private val entrySeq = AtomicInteger(0)
    // A tap on the mic while the owner talks: the recording in progress ends and goes out.
    private val finish = AtomicBoolean(false)

    fun init(ctx: Context) {
        app = ctx.applicationContext
        _direct.value = runBlocking { Settings.direct(app).first() }
        _quiet.value = runBlocking { Settings.quiet(app).first() }
        watchConnectivity()
    }

    fun setVisible(v: Boolean) {
        _visible.value = v
        if (v) syncHistory()
    }

    fun setPhase(p: Phase) {
        announcing = false
        _phase.value = p
        if (p == Phase.Idle) {
            scheduleSubtitleClear(SUBTITLE_LINGER_MS)
            MusicPause.release(app)
        }
    }

    fun userSaid(text: String, attachments: List<Attachment> = emptyList()) {
        if (text.isBlank() && attachments.isEmpty()) return
        _transcript.update { it + TranscriptEntry(entrySeq.incrementAndGet().toLong(), fromOwner = true, text = text.trim(), attachments = attachments.map { a -> a.sent() }) }
    }

    fun keplerSaid(text: String) {
        if (text.isBlank()) return
        _transcript.update { it + TranscriptEntry(entrySeq.incrementAndGet().toLong(), fromOwner = false, text = readable(text)) }
    }

    /** A sentence just became audible (or, for proactive messages, visible). */

    fun sentenceStarted(text: String, durationMs: Long) {
        val clean = plainSpeech(text)
        if (clean.isEmpty()) return
        subtitleClearJob?.cancel()
        val line = SubtitleLine(lineSeq.incrementAndGet().toLong(), clean, SystemClock.uptimeMillis(), durationMs)
        _subtitles.update { (it + line).takeLast(SUBTITLE_LINES) }
    }

    fun showError(msg: String) {
        _error.value = msg
        errorClearJob?.cancel()
        errorClearJob = scope.launch {
            delay(ERROR_SHOW_MS)
            _error.value = null
        }
    }

    fun clearSession() {
        _transcript.value = emptyList()
        _subtitles.value = emptyList()
    }

    // The conversations of the Keplers the app was on, by id: back on one, its own stands there at once.
    private val kept = mutableMapOf<String, List<TranscriptEntry>>()
    private var shownOf: String? = null

    /** Another Kepler, [id], is active: its conversation replaces this one's. */
    fun switched(id: String) {
        shownOf?.let { kept[it] = _transcript.value }
        shownOf = id
        clearSession()
        val had = kept[id].orEmpty()
        _transcript.value = had
        historyAsked = had.isNotEmpty()
        if (had.isEmpty()) loadHistory() else syncHistory()
    }

    /** Whose conversation the app starts with. */
    fun startsWith(id: String) { shownOf = shownOf ?: id }

    // The phone's conversation and the orbit's are one (VoiceStreamClient.CHAT_ID): after a restart the app shows what
    // was said before, here or on the PC.
    private const val HISTORY_ENTRIES = 40
    @Volatile private var historyAsked = false

    /** Once per process, while the conversation here is empty; asked again next time when the server was out of reach. */
    fun loadHistory() {
        if (historyAsked || _transcript.value.isNotEmpty()) return
        historyAsked = true
        val of = shownOf
        scope.launch {
            try {
                val entries = historyEntries(Server.get(Server.config(app), "/api/chat/history", mapOf("chatId" to VoiceStreamClient.CHAT_ID)))
                if (_transcript.value.isEmpty() && of == shownOf) _transcript.value = entries // not under another Kepler chosen meanwhile
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (of == shownOf) historyAsked = false
                Log.w(TAG, "conversation history not loaded", e)
            }
        }
    }

    /**
     * The conversation here against the server's, when the app is back in view, after each answer and every few seconds
     * while it is in front (Feeds): an answer that finished while the app was closed (killed mid-answer by an update) or a
     * turn from the PC or a room is missing here, and the server's conversation replaces this one. In step, nothing changes (pictures sent from here stay with their messages).
     */
    fun syncHistory() {
        if (!historyAsked || _transcript.value.isEmpty() || busy || answerJob != null || _phase.value != Phase.Idle) return
        val of = shownOf
        scope.launch {
            try {
                val fresh = historyEntries(Server.get(Server.config(app), "/api/chat/history", mapOf("chatId" to VoiceStreamClient.CHAT_ID)))
                if (busy || answerJob != null || _phase.value != Phase.Idle || of != shownOf) return@launch
                val theirs = fresh.filter { !it.fromOwner }.map { it.text }
                val ours = _transcript.value.filter { !it.fromOwner }.map { it.text }
                val n = minOf(theirs.size, ours.size)
                if (theirs.takeLast(n) != ours.takeLast(n) || theirs.size > ours.size) _transcript.value = fresh
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "conversation not synced", e)
            }
        }
    }

    private fun historyEntries(raw: String): List<TranscriptEntry> =
        serverJson.parseToJsonElement(raw).jsonArray.takeLast(HISTORY_ENTRIES).flatMap { el ->
            val o = el.jsonObject
            fun text(key: String) = (o[key] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }
            val pictures = (o["pictures"] as? JsonArray)?.let(ChatPicture::fromJson).orEmpty()
            if ((o["proactive"] as? JsonPrimitive)?.booleanOrNull == true) {
                listOfNotNull(text("message")?.let { said(false, readable(it)).copy(pictures = pictures) })
            } else {
                listOfNotNull(text("question")?.let { said(true, it) }, text("reply")?.let { said(false, readable(it)).copy(pictures = pictures) })
            }
        }

    private fun said(fromOwner: Boolean, text: String) = TranscriptEntry(entrySeq.incrementAndGet().toLong(), fromOwner, text)

    // ── Turns ──────────────────────────────────────────────────────────

    /**
     * The mic button: a tap starts the owner's turn, the next tap sends it; while the assistant thinks or
     * speaks, a tap stops it (sometimes the rest is obvious).
     */
    fun talk(ctx: Context) {
        when (_phase.value) {
            Phase.Thinking, Phase.Speaking -> interrupt()
            Phase.Listening -> finish.set(true)
            Phase.Idle -> startTalking(ctx)
        }
    }

    /**
     * The owner's tap while the assistant is busy: speaking an answer, its voice stops and the text keeps coming
     * (a long answer read, not heard, costs no more speech); thinking — or a second tap — stops it altogether.
     */
    fun interrupt() {
        val mute = silence
        if (_phase.value == Phase.Speaking && mute != null) mute() else stopTurn()
    }

    private fun startTalking(ctx: Context) {
        if (WakeWordService.isRunning) {
            // The service owns the mic — it records until the next tap.
            turnJob?.cancel()
            WakeWordService.trigger(ctx, manual = true)
            return
        }
        runTurn {
            setPhase(Phase.Listening)
            Haptics.tick(app)
            val file = recordUntilTapped(app)
            if (file == null) {
                setPhase(Phase.Idle)
                return@runTurn
            }
            try { askAudio(file) } finally { file.delete() }
            followUps()
        }
    }

    // The answer asked something and the app is in front: the microphone opens again, hands-free — up to half a
    // minute for the owner to think, the end heard as they stop —, as long as the answers keep asking.
    private suspend fun followUps() {
        while (takeFollowUp() && _visible.value && !PhoneDnd.on.value) {
            setPhase(Phase.Listening)
            Cues.listening()
            recordingStarts()
            val file = PcmVadRecorder(app, until = ::finishRequested, waitMs = FOLLOW_UP_WAIT_MS) { rms -> LevelMeter.publish(LevelMeter.fromPcm(rms)) }.record()
            Cues.ended(scope, sent = file != null)
            if (file == null) {
                setPhase(Phase.Idle)
                return
            }
            try { askAudio(file) } finally { file.delete() }
        }
    }

    /** A recording starts: a tap from here on ends it. */
    fun recordingStarts() = finish.set(false)

    /** True once the owner tapped to end the recording in progress (the VAD recorder asks it too). */
    fun finishRequested(): Boolean = finish.get()

    /**
     * Records AAC until the owner taps again (or [TALK_MAX_MS] pass); null for a tap-tap with nothing
     * in it. Used by UI turns and, while it runs, by the wake-word service.
     */
    suspend fun recordUntilTapped(ctx: Context): File? {
        recordingStarts()
        val rec = AudioRecorder(ctx)
        rec.start()
        val t0 = SystemClock.uptimeMillis()
        try {
            while (!finish.get() && SystemClock.uptimeMillis() - t0 < TALK_MAX_MS) {
                LevelMeter.publish(LevelMeter.fromPcm(rec.maxAmplitude().toFloat()))
                delay(33)
            }
        } catch (e: CancellationException) {
            rec.cancel()
            throw e
        }
        if (SystemClock.uptimeMillis() - t0 < TALK_MIN_MS) {
            rec.cancel()
            return null
        }
        return rec.stop()
    }

    /**
     * Hands-free turn (tile, widget, a notification's "Reply"): records until the owner stops
     * talking — or taps — then asks the server. While the wake-word service runs it owns the mic, so it
     * records instead.
     */
    fun startListening(ctx: Context, tick: Boolean = true) {
        if (WakeWordService.isRunning) {
            turnJob?.cancel()
            WakeWordService.trigger(ctx)
            return
        }
        runTurn {
            setPhase(Phase.Listening)
            if (tick) Haptics.tick(app)
            recordingStarts()
            val file = PcmVadRecorder(app, until = ::finishRequested) { rms -> LevelMeter.publish(LevelMeter.fromPcm(rms)) }.record()
            if (file == null) {
                Log.d(TAG, "no speech captured")
                setPhase(Phase.Idle)
                return@runTurn
            }
            try { askAudio(file) } finally { file.delete() }
            followUps()
        }
    }

    /** A typed message, with what the composer holds (Composer.take). */
    fun sendText(text: String) {
        val q = text.trim()
        if (q.isEmpty() && Composer.pending.value.isEmpty()) return
        val attached = Composer.take()
        // Sent while the assistant still answers (the wake word's answer too): that answer ends, this one takes over.
        answerJob?.cancel()
        runTurn {
            userSaid(q, attached)
            val events = if (dryRun) dryRunEvents("text") else VoiceStreamClient(Server.config(app)).streamText(q, attachments = attached)
            playAnswer(app, events, echoTranscript = false)
        }
    }

    /** Stops what the assistant is doing now: a UI turn, the answer the wake-word service plays, a message it reads out. */
    fun stopTurn() {
        turnJob?.cancel()
        answerJob?.cancel()
        if (announcing) setPhase(Phase.Idle)
    }

    /** Debug builds only (DebugReceiver): plays canned events through the real answer pipeline. */
    fun debugTurn(events: Flow<VoiceStreamEvent>) = runTurn {
        playAnswer(app, events, echoTranscript = false)
    }

    // A spoken message takes along what the composer holds (a photo, then "what is this?").
    private suspend fun askAudio(file: File) {
        val attached = Composer.take()
        playAnswer(app, audioQuestion(Server.config(app), file, attachments = attached), attachments = attached)
    }

    /** The streamed answer to a recorded question (wake-word service, UI turns, a call). */
    fun audioQuestion(cfg: ServerConfig, file: File, chatId: String = VoiceStreamClient.CHAT_ID, attachments: List<Attachment> = emptyList()): Flow<VoiceStreamEvent> =
        if (dryRun) dryRunEvents("audio, ${file.length()} bytes") else VoiceStreamClient(cfg).stream(file, chatId, attachments)

    /** The streamed answer to a typed question (a call's opening turn). */
    fun textQuestion(cfg: ServerConfig, text: String, chatId: String): Flow<VoiceStreamEvent> =
        if (dryRun) dryRunEvents("text") else VoiceStreamClient(cfg).streamText(text, chatId)

    private fun dryRunEvents(what: String): Flow<VoiceStreamEvent> = flow {
        Log.i(TAG, "dry run — not sent to the server ($what)")
        emit(VoiceStreamEvent.ReplyText("Dry run: nothing was sent to the server ($what)."))
        emit(VoiceStreamEvent.Done)
    }

    private fun runTurn(block: suspend () -> Unit) {
        turnJob?.cancel()
        turnJob = scope.launch {
            if (activeTurns.incrementAndGet() == 1) AnswerService.start(app)
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "turn failed", e)
                showError(e.message ?: e.javaClass.simpleName)
            } finally {
                // A replacing turn owns the phase now.
                if (activeTurns.decrementAndGet() == 0) {
                    AnswerService.stop(app)
                    if (_phase.value != Phase.Idle) setPhase(Phase.Idle)
                }
            }
        }
    }

    /**
     * Plays a streamed answer: queues the sentence MP3s, shows each sentence as a subtitle and in
     * the transcript when it becomes audible, and meters the playback level. Returns once the stream
     * is done and drained — or [stopTurn] ended it. Used by the wake-word service and by UI-started
     * turns alike. [attachments]: what went along with the question, shown with it when the server echoes it.
     */
    suspend fun playAnswer(ctx: Context, events: Flow<VoiceStreamEvent>, echoTranscript: Boolean = true, attachments: List<Attachment> = emptyList()) = coroutineScope {
        val job = launch { answer(ctx, events, echoTranscript, attachments) }
        answerJob = job
        job.join()
        if (answerJob === job) answerJob = null
        // Stopped by the owner, not replaced: the assistant is quiet again.
        if (job.isCancelled && isActive) setPhase(Phase.Idle)
        else if (!job.isCancelled) syncHistory()
    }

    private suspend fun answer(ctx: Context, events: Flow<VoiceStreamEvent>, echoTranscript: Boolean, attachments: List<Attachment>) {
        replyAwaited = false
        setPhase(Phase.Thinking)
        var first = true
        val live = AtomicReference<Long?>(null)
        var reply: String? = null
        val queue = AudioQueue(ctx) { text, durationMs ->
            if (first) {
                first = false
                Haptics.soft(ctx)
            }
            if (_phase.value != Phase.Speaking) setPhase(Phase.Speaking)
            sentenceStarted(text, durationMs.toLong())
            live.set(spoke(live.get(), text))
        }
        // Muted: the voice stops, its waiting sentences go to the transcript unheard, and the server is told to speak
        // no more of this answer (its id comes first in the stream; a mute before it goes once it is there).
        var turnId: String? = null
        var muted = false
        fun tellServer(id: String) = scope.launch {
            try { Server.post(Server.config(ctx), "/api/voice/mute", buildJsonObject { put("turnId", id) }) }
            catch (e: Exception) { Log.w(TAG, "mute not delivered (the answer may be over)", e) }
        }
        val mute = {
            if (!muted) {
                muted = true
                // Cut short by the owner: no follow-up for what they did not hear out.
                replyAwaited = false
                scope.launch {
                    queue.mute().forEach { live.set(spoke(live.get(), it)) }
                    _subtitles.value = emptyList()
                    setPhase(Phase.Thinking)
                }
                turnId?.let(::tellServer)
            }
        }
        silence = mute
        try {
            events.collect { ev ->
                when (ev) {
                    is VoiceStreamEvent.Turn -> { turnId = ev.id; if (muted) tellServer(ev.id) }
                    is VoiceStreamEvent.Transcript -> if (echoTranscript) userSaid(ev.text, attachments)
                    is VoiceStreamEvent.Tool -> live.set(stepped(live.get(), Step(ev.name, ev.detail)))
                    is VoiceStreamEvent.Picture -> live.set(showed(live.get(), ChatPicture(ev.url, ev.caption)))
                    is VoiceStreamEvent.Audio ->
                        if (muted) live.set(spoke(live.get(), ev.text))
                        else queue.enqueue(AndroidBase64.decode(ev.base64, AndroidBase64.DEFAULT), ev.text, ev.ms)
                    is VoiceStreamEvent.Text -> live.set(spoke(live.get(), ev.text))
                    is VoiceStreamEvent.ReplyText -> reply = ev.text
                    is VoiceStreamEvent.ExpectsReply -> replyAwaited = ev.reply && !muted
                    is VoiceStreamEvent.Error -> showError(ev.message)
                    VoiceStreamEvent.Done -> Unit
                }
            }
            queue.awaitIdle()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "answer stream failed", e)
            showError(e.message ?: e.javaClass.simpleName)
        } finally {
            // Stopped or replaced: nothing waits for a reply.
            if (!currentCoroutineContext().isActive) replyAwaited = false
            if (silence === mute) silence = null
            queue.release()
            settle(live.get(), reply)
            // Finished while the owner is elsewhere: the answer comes to them (the background service's notice ends with it).
            val done = reply?.let(::readable)?.takeIf { it.isNotBlank() }?.let { linkParts(it).joinToString("") { p -> p.text } }
            if (done != null && !_visible.value && currentCoroutineContext().isActive) Notifications.post(ctx, ctx.getString(R.string.answer_ready), done)
            // Cancelled = replaced or stopped; whoever cancelled decides the next phase.
            if (currentCoroutineContext().isActive) setPhase(Phase.Idle)
        }
    }

    // The live entry of the answer playing: a new one with its first sentence, then each sentence appended.
    private fun spoke(id: Long?, sentence: String): Long? {
        val clean = plainSpeech(sentence)
        if (clean.isEmpty()) return id
        if (id == null) {
            val e = TranscriptEntry(entrySeq.incrementAndGet().toLong(), fromOwner = false, text = clean, live = true, current = clean)
            _transcript.update { it + e }
            return e.id
        }
        _transcript.update { list -> list.map { if (it.id == id) it.copy(text = if (it.text.isEmpty()) clean else "${it.text} $clean", current = clean) else it } }
        return id
    }

    // A step of the answer under way: the live entry gets it (a new one, still without words, for the first).
    private fun stepped(id: Long?, step: Step): Long {
        if (id == null) {
            val e = TranscriptEntry(entrySeq.incrementAndGet().toLong(), fromOwner = false, text = "", live = true, steps = listOf(step))
            _transcript.update { it + e }
            return e.id
        }
        _transcript.update { list -> list.map { if (it.id == id) it.copy(steps = it.steps + step) else it } }
        return id
    }

    // A picture of the answer under way: the live entry gets it (a new one, still without words, for the first).
    private fun showed(id: Long?, picture: ChatPicture): Long {
        if (id == null) {
            val e = TranscriptEntry(entrySeq.incrementAndGet().toLong(), fromOwner = false, text = "", live = true, pictures = listOf(picture))
            _transcript.update { it + e }
            return e.id
        }
        _transcript.update { list -> list.map { if (it.id == id) it.copy(pictures = it.pictures + picture) else it } }
        return id
    }

    // The answer is over: its entry holds the whole reply (an answer without audio gets one now).
    private fun settle(id: Long?, reply: String?) {
        val full = reply?.let(::readable)?.takeIf { it.isNotBlank() }
        if (id == null) {
            if (full != null) _transcript.update { it + TranscriptEntry(entrySeq.incrementAndGet().toLong(), fromOwner = false, text = full) }
            return
        }
        _transcript.update { list -> list.map { if (it.id == id) it.copy(text = full ?: it.text, live = false, current = null) else it } }
    }

    /**
     * A proactive message while the app is visible: the figure "wakes up" — speaks briefly
     * (modelled envelope, no audio) with the message as subtitle. [aloud]: it is read out instead (readOut), unless
     * the header's speaker is off.
     */
    fun announce(text: String, aloud: Boolean = false) {
        scope.launch {
            keplerSaid(text)
            if (aloud && !_quiet.value) return@launch readOut(text)
            if (_phase.value != Phase.Idle || busy) return@launch
            val ms = max(ANNOUNCE_MIN_MS, plainSpeech(text).split(' ').size * MS_PER_WORD)
            Haptics.soft(app)
            sentenceStarted(text, ms)
            _phase.value = Phase.Speaking
            announcing = true
            delay(ms + 400)
            if (announcing) setPhase(Phase.Idle)
        }
    }

    // A message read out in the assistant's voice, once the conversation under way is over — an answer, a follow-up, a
    // call, a session's hands-free: its microphone would take the voice for the owner's. Left by then, the app stays
    // silent: the notification has it.
    private suspend fun readOut(text: String) {
        // Quiet twice in a row: between an answer and its follow-up recording the phase is idle for a moment.
        var calm = 0
        while (true) {
            calm = if (busy || _phase.value != Phase.Idle || KeplerCall.micHeld.value || SessionVoice.listening) 0 else calm + 1
            if (calm >= 2) break
            delay(CALM_CHECK_MS)
        }
        if (!_visible.value || _quiet.value || PhoneDnd.on.value) return
        runTurn {
            val audio = Server.speech(Server.config(app), text)
            val queue = AudioQueue(app) { said, durationMs ->
                Haptics.soft(app)
                setPhase(Phase.Speaking)
                sentenceStarted(said, durationMs.toLong())
            }
            try {
                queue.enqueue(audio, text)
                queue.awaitIdle()
            } finally {
                queue.release()
            }
        }
    }

    private fun scheduleSubtitleClear(afterMs: Long) {
        subtitleClearJob?.cancel()
        subtitleClearJob = scope.launch {
            delay(afterMs)
            if (_phase.value == Phase.Idle) _subtitles.value = emptyList()
        }
    }

    private fun watchConnectivity() {
        val cm = app.getSystemService(ConnectivityManager::class.java)
        _online.value = cm.getNetworkCapabilities(cm.activeNetwork)
            ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
        cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                _online.value = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            }

            override fun onLost(network: Network) {
                _online.value = false
            }
        })
    }

    // Spoken text is often a chat answer — drop the markdown noise (same rule as the VS Code subtitles).
    private fun plainSpeech(s: String): String = s
        .replace(Regex("\\[([^\\]]+)\\]\\([^)]+\\)"), "$1")
        .replace(Regex("[*_`#>]+"), "")
        .replace(Regex("(?m)^\\s*[-•]\\s+"), "")
        .replace(Regex("\\s+"), " ")
        .trim()

    // The transcript keeps an answer's lines and lists, without the markdown marks; its links are shown as links (ChatLinks.kt).
    private fun readable(s: String): String = s
        .replace(Regex("\\*\\*|(?<![\\w/])__|__(?![\\w/])|`"), "")
        .replace(Regex("(?m)^#{1,6}\\s*"), "")
        .replace(Regex("(?m)^\\s*[-*]\\s+"), "• ")
        .trim()
}
