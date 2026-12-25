package dev.kepler.android

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** First launch without a server: the setup over the whole screen. */
@Composable
fun SetupScreen(prefill: ServerConfig?, onSaved: (ServerConfig) -> Unit) {
    Box(Modifier.fillMaxSize().background(JColors.Bg).systemBarsPadding().imePadding(), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier.widthIn(max = 520.dp).fillMaxWidth().verticalScroll(rememberScrollState()).padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text(stringResource(R.string.setup_title), color = JColors.Ink, fontFamily = JFonts.Display, fontWeight = FontWeight.SemiBold, fontSize = 26.sp)
            Text(stringResource(R.string.setup_intro), color = JColors.Said, fontSize = 14.sp, lineHeight = 20.sp)
            ServerSetup(current = null, prefill = prefill, onSaved = onSaved)
        }
    }
}

private sealed class TestState {
    object Idle : TestState()
    object Testing : TestState()
    data class Ok(val name: String, val version: String) : TestState()
    data class Failed(val message: String) : TestState()
}

/**
 * The server's address and token: typed in, or scanned from the pairing QR code the server's setup wizard shows
 * (`kepler://pair?url=…&token=…`). "Test connection" asks GET /api/ping; Save keeps them once the address passes
 * ServerLink.check (plain http only to a private address).
 */
@Composable
fun ServerSetup(current: ServerConfig?, prefill: ServerConfig?, onSaved: (ServerConfig) -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val start = prefill ?: current
    var url by remember(start) { mutableStateOf(start?.url ?: "") }
    var token by remember(start) { mutableStateOf(start?.token ?: "") }
    var test by remember(start) { mutableStateOf<TestState>(TestState.Idle) }
    var problem by remember(start) { mutableStateOf<String?>(null) }

    fun checked(): ServerConfig? {
        problem = null
        val c = ServerLink.check(url)
        if (c is UrlCheck.Bad) {
            problem = ctx.getString(
                when (c.problem) {
                    UrlProblem.Empty -> R.string.setup_url_empty
                    UrlProblem.Scheme -> R.string.setup_url_scheme
                    UrlProblem.Host -> R.string.setup_url_host
                    UrlProblem.Cleartext -> R.string.setup_url_cleartext
                },
            )
            return null
        }
        if (token.isBlank()) { problem = ctx.getString(R.string.setup_token_empty); return null }
        return ServerConfig((c as UrlCheck.Ok).url, token.trim())
    }

    fun runTest() {
        val cfg = checked() ?: return
        test = TestState.Testing
        scope.launch {
            test = try {
                val info = Server.ping(cfg)
                TestState.Ok(info.name.ifBlank { ctx.getString(R.string.app_name) }, info.version)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ServerHttpException) {
                TestState.Failed(if (e.code == 401 || e.code == 403) ctx.getString(R.string.setup_test_refused) else e.message.orEmpty())
            } catch (e: Exception) {
                TestState.Failed(e.message ?: e.javaClass.simpleName)
            }
        }
    }

    fun scan() {
        val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        GmsBarcodeScanning.getClient(ctx, options).startScan()
            .addOnSuccessListener { code ->
                val link = ServerLink.parsePairLink(code.rawValue.orEmpty())
                if (link == null) {
                    problem = ctx.getString(R.string.setup_scan_not_pairing)
                } else {
                    url = link.url
                    token = link.token
                    runTest()
                }
            }
            .addOnFailureListener { e -> problem = ctx.getString(R.string.setup_scan_failed, e.message.orEmpty()) }
    }

    val filled = url.isNotBlank() && token.isNotBlank() // then saving is the next step, before that the scan
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        if (prefill != null) SetNote(stringResource(R.string.setup_from_link), JColors.Amber)
        SetButton(stringResource(R.string.setup_scan), Modifier.fillMaxWidth(), look = if (filled) Look.Plain else Look.Go) { scan() }
        SetSection(stringResource(R.string.setup_by_hand))
        SetBox {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    SetTitle(stringResource(R.string.setup_url))
                    SetupField(url, { url = it; test = TestState.Idle }, placeholder = "https://kepler.example.ts.net", keyboard = KeyboardType.Uri)
                    SetNote(stringResource(R.string.setup_url_hint))
                }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    SetTitle(stringResource(R.string.setup_token))
                    SetupField(token, { token = it; test = TestState.Idle }, placeholder = "", secret = true)
                }
            }
        }
        problem?.let { SetNote(it, JColors.Red) }
        when (val t = test) {
            TestState.Idle -> Unit
            TestState.Testing -> SetNote(stringResource(R.string.setup_testing))
            is TestState.Ok -> SetNote(stringResource(R.string.setup_test_ok, t.name, t.version), JColors.Green)
            is TestState.Failed -> SetNote(stringResource(R.string.setup_test_failed, t.message), JColors.Red)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            SetButton(stringResource(R.string.setup_test), Modifier.weight(1f), enabled = filled && test != TestState.Testing) { runTest() }
            SetButton(stringResource(R.string.save), Modifier.weight(1f), look = if (filled) Look.Go else Look.Plain) { checked()?.let(onSaved) }
        }
    }
}

/**
 * The optional wake word: openWakeWord's two feature models and one classifier per word, imported from files
 * (WakeModels); the chosen word is the one the listener answers to. The wake-word toggle shows on the voice tab only
 * while the feature models and a word are there; then the test runs every word side by side (WakeTest).
 */
@Composable
fun WakeWordSettings() {
    val ctx = LocalContext.current
    val features by WakeModels.features.collectAsState()
    val words by WakeModels.words.collectAsState()
    val ready by WakeModels.ready.collectAsState()
    val chosen by Settings.wakeWord(ctx).collectAsState(initial = null)
    val active = chosen?.takeIf { it in words } ?: words.firstOrNull()
    val teaching by WakeEnroll.state.collectAsState()
    // Which words have a voice check (WakeVerifier): read again when teaching ends or a check is removed.
    var checksSeen by remember { mutableIntStateOf(0) }
    val voiced = remember(words, teaching?.step, checksSeen) { words.associateWith { WakeVerifier.file(ctx, it).isFile } }
    // What the picker imports: a feature model, or (none) a wake word.
    var importing by remember { mutableStateOf<WakeModels.Feature?>(null) }
    var importingWord by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val feature = importing
        val word = importingWord
        importing = null
        importingWord = false
        if (uri == null || (feature == null && !word)) return@rememberLauncherForActivityResult
        KeplerSession.scope.launch {
            error = try {
                if (feature != null) WakeModels.importFeature(ctx, feature, uri) else WakeModels.importWord(ctx, uri)
                null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                ctx.getString(R.string.wake_import_failed, e.message ?: e.javaClass.simpleName)
            }
        }
    }
    SetHint(stringResource(R.string.wake_section_hint))
    SetSection(stringResource(R.string.wake_words))
    SetBox {
        for (word in words) {
            val isActive = word == active
            Row(
                Modifier.fillMaxWidth().heightIn(min = 64.dp).selectable(selected = isActive, role = Role.RadioButton) {
                    if (!isActive) KeplerSession.scope.launch {
                        Settings.setWakeWord(ctx, word)
                        // The listener reads its word when it starts: a running one starts again with the new one.
                        if (WakeWordService.isRunning && !WakeTest.running) {
                            WakeWordService.stop(ctx)
                            WakeWordService.start(ctx)
                        }
                    }
                }.padding(horizontal = 16.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Box(Modifier.size(22.dp).clip(CircleShape).border(2.dp, if (isActive) JColors.Ice else JColors.Dim, CircleShape), contentAlignment = Alignment.Center) {
                    if (isActive) Box(Modifier.size(11.dp).clip(CircleShape).background(JColors.Ice))
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    SetTitle(word)
                    SetNote(stringResource(if (isActive) R.string.wake_word_active else R.string.wake_word_choose), if (isActive) JColors.Green else JColors.Mute)
                }
            }
            Column(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SetButton(stringResource(if (voiced[word] == true) R.string.wake_voice_again else R.string.wake_voice), Modifier.weight(1f), enabled = teaching == null && !WakeTest.running) { WakeEnroll.start(ctx, word) }
                    Armed { armed, tap -> SetButton(stringResource(if (armed) R.string.kepler_remove_confirm else R.string.wake_word_remove), Modifier.weight(1f)) { if (tap()) WakeModels.removeWord(ctx, word) } }
                }
                if (voiced[word] == true) SetButton(stringResource(R.string.voice_off), Modifier.fillMaxWidth()) { WakeVerifier.remove(ctx, word); checksSeen++ }
            }
            HairLine()
        }
        SetRow(stringResource(R.string.wake_word_add), null, Icons.Outlined.Add) {
            importingWord = true
            picker.launch(arrayOf("*/*"))
        }
    }
    error?.let { SetNote(it, JColors.Red) }
    teaching?.let { SetBox { Column(Modifier.padding(16.dp)) { VoiceTeachPanel(it) } } }
    if (ready && teaching == null) {
        SetSection(stringResource(R.string.wake_test))
        SetBox { Column(Modifier.padding(16.dp)) { WakeTestPanel() } }
    }
    SetSection(stringResource(R.string.wake_models))
    SetBox {
        for (feature in WakeModels.Feature.entries) {
            val have = feature in features
            if (feature != WakeModels.Feature.entries.first()) HairLine()
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    SetTitle(stringResource(if (feature == WakeModels.Feature.Mel) R.string.wake_model_mel else R.string.wake_model_embedding))
                    SetNote(stringResource(if (have) R.string.wake_model_imported else R.string.wake_model_missing), if (have) JColors.Green else JColors.Mute)
                }
                SetButton(stringResource(R.string.wake_import)) {
                    importing = feature
                    picker.launch(arrayOf("*/*"))
                }
            }
        }
    }
    if (features.isNotEmpty() || words.isNotEmpty()) SetBox {
        Armed { armed, tap -> SetRow(stringResource(if (armed) R.string.kepler_remove_confirm else R.string.wake_remove), null, Icons.Outlined.DeleteOutline, titleColor = JColors.Red) { if (tap()) WakeModels.clear(ctx) } }
    }
}

/**
 * Teaching a word the owner's voice (WakeEnroll): the step's words, its count and the word's live score, the buttons on.
 */
@Composable
private fun VoiceTeachPanel(s: WakeEnroll.State) {
    val ctx = LocalContext.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SetTitle(stringResource(R.string.voice_teach_title, s.word))
        Text(
            when (s.step) {
                WakeEnroll.Step.Say -> stringResource(R.string.voice_step_say, s.word, WakeEnroll.SAYS)
                WakeEnroll.Step.Talk -> stringResource(R.string.voice_step_talk, s.word)
                WakeEnroll.Step.Room -> stringResource(R.string.voice_step_room)
                WakeEnroll.Step.Training -> stringResource(R.string.voice_step_training)
                WakeEnroll.Step.Done -> stringResource(R.string.voice_done, (s.passed * 100).toInt(), s.word, (s.stopped * 100).toInt())
                WakeEnroll.Step.Failed -> stringResource(R.string.voice_failed, s.error.orEmpty())
            },
            color = if (s.step == WakeEnroll.Step.Failed) JColors.Red else JColors.Said, fontSize = 13.sp, lineHeight = 18.sp,
        )
        val listening = s.step == WakeEnroll.Step.Say || s.step == WakeEnroll.Step.Talk || s.step == WakeEnroll.Step.Room
        if (listening) {
            Text(
                if (s.step == WakeEnroll.Step.Say) stringResource(R.string.voice_says, s.says, WakeEnroll.SAYS) else stringResource(R.string.voice_samples, s.noes),
                color = JColors.Ink, fontSize = 13.sp, fontFamily = JFonts.Mono,
            )
            val live = s.live.coerceIn(0f, 1f)
            Box(Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)).background(JColors.Well)) {
                Box(Modifier.fillMaxWidth(live).fillMaxHeight().background(if (live >= 0.5f) JColors.Green else JColors.Ice))
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            when (s.step) {
                // Five times the word at least; a good part of a minute of each "no".
                WakeEnroll.Step.Say -> SetButton(stringResource(R.string.voice_next), Modifier.weight(1f), enabled = s.says >= 5) { WakeEnroll.next(ctx) }
                WakeEnroll.Step.Talk -> SetButton(stringResource(R.string.voice_next), Modifier.weight(1f), enabled = s.noes >= 150) { WakeEnroll.next(ctx) }
                WakeEnroll.Step.Room -> SetButton(stringResource(R.string.voice_train), Modifier.weight(1f), enabled = s.noes >= 300) { WakeEnroll.next(ctx) }
                WakeEnroll.Step.Training -> Unit
                WakeEnroll.Step.Done, WakeEnroll.Step.Failed -> SetButton(stringResource(R.string.voice_close), Modifier.weight(1f)) { WakeEnroll.cancel() }
            }
            if (listening) SetButton(stringResource(R.string.voice_cancel), Modifier.weight(1f)) { WakeEnroll.cancel() }
        }
    }
}

/**
 * The wake-word test: every imported word side by side in the listener (no beep, no recording) — its live score, its
 * events at each threshold, the clock and the battery; the results copied as text.
 */
@Composable
private fun WakeTestPanel() {
    val ctx = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val stats by WakeTest.stats.collectAsState()
    var mode by remember { mutableStateOf(WakeTest.Mode.Say) }
    val running = stats?.let { it.endedAt == null } == true
    // The clock and the battery, read again each second while a test runs.
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    var battery by remember { mutableStateOf(WakeTest.battery(ctx)) }
    LaunchedEffect(running) {
        while (running) {
            now = System.currentTimeMillis()
            battery = WakeTest.battery(ctx)
            delay(1000)
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Choice(WakeTest.Mode.entries.map { it to stringResource(if (it == WakeTest.Mode.Say) R.string.wake_test_say else R.string.wake_test_background) }, mode, enabled = !running) { mode = it }
        SetNote(stringResource(if (mode == WakeTest.Mode.Say) R.string.wake_test_say_hint else R.string.wake_test_background_hint))
        if (running) {
            SetButton(stringResource(R.string.wake_test_stop), Modifier.fillMaxWidth()) { WakeWordService.stop(ctx) }
        } else {
            SetButton(stringResource(R.string.wake_test_start), Modifier.fillMaxWidth()) {
                WakeTest.clear()
                WakeWordService.startTest(ctx, mode)
            }
        }
        stats?.let { s ->
            val ms = (s.endedAt ?: now) - s.startedAt
            Text(
                String.format(Locale.ROOT, "%d:%02d · %d events · battery %d%% → %d%%", ms / 60_000, (ms / 1000) % 60, s.events.size, s.battery0, battery),
                color = JColors.Said, fontSize = 12.sp, fontFamily = JFonts.Mono,
            )
            for ((i, w) in s.words.withIndex()) {
                val live = s.live.getOrElse(i) { 0f }.coerceIn(0f, 1f)
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(w, color = JColors.Ink, fontSize = 13.sp, fontFamily = JFonts.Mono, modifier = Modifier.weight(1f))
                    Text(
                        WakeTest.THRESHOLDS.joinToString("  ") { t -> String.format(Locale.ROOT, "≥%.1f %d", t, WakeTest.count(s, w, t)) },
                        color = JColors.Said, fontSize = 12.sp, fontFamily = JFonts.Mono,
                    )
                }
                if (s.voiced.getOrElse(i) { false }) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text("  + voice", color = JColors.Mute, fontSize = 12.sp, fontFamily = JFonts.Mono, modifier = Modifier.weight(1f))
                        Text(
                            WakeTest.THRESHOLDS.joinToString("  ") { t -> String.format(Locale.ROOT, "≥%.1f %d", t, WakeTest.count(s, w, t, voiced = true)) },
                            color = JColors.Said, fontSize = 12.sp, fontFamily = JFonts.Mono,
                        )
                    }
                }
                Box(Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)).background(JColors.Well)) {
                    Box(Modifier.fillMaxWidth(live).fillMaxHeight().background(if (live >= 0.5f) JColors.Green else JColors.Ice))
                }
            }
            SetButton(stringResource(R.string.wake_test_copy), Modifier.fillMaxWidth()) {
                clipboard.setText(AnnotatedString(WakeTest.report(s, WakeTest.battery(ctx))))
            }
        }
    }
}

@Composable
private fun SetupField(value: String, onChange: (String) -> Unit, placeholder: String, secret: Boolean = false, keyboard: KeyboardType = KeyboardType.Text) {
    BasicTextField(
        value = value,
        onValueChange = onChange,
        textStyle = TextStyle(color = JColors.Ink, fontSize = 16.sp, fontFamily = JFonts.Sans),
        cursorBrush = SolidColor(JColors.Ice),
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = if (secret) KeyboardType.Password else keyboard, autoCorrectEnabled = false),
        visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(JColors.Bg)
            .border(1.dp, JColors.Edge, RoundedCornerShape(12.dp))
            .padding(horizontal = 14.dp, vertical = 14.dp),
        decorationBox = { inner ->
            if (value.isEmpty() && placeholder.isNotEmpty()) Text(placeholder, color = JColors.Placeholder, fontSize = 16.sp)
            inner()
        },
    )
}
