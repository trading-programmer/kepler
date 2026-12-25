package dev.kepler.android

import android.Manifest
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.Spacer
import androidx.compose.runtime.mutableIntStateOf
import java.util.Locale
import kotlinx.coroutines.delay
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.foundation.layout.fillMaxHeight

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

    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        if (prefill != null) Text(stringResource(R.string.setup_from_link), color = JColors.Amber, fontSize = 13.sp, lineHeight = 18.sp)
        Column {
            FieldLabel(stringResource(R.string.setup_url))
            SetupField(url, { url = it; test = TestState.Idle }, placeholder = "https://kepler.example.ts.net", keyboard = KeyboardType.Uri)
            Text(stringResource(R.string.setup_url_hint), color = JColors.Mute, fontSize = 12.sp, lineHeight = 17.sp, modifier = Modifier.padding(top = 6.dp))
        }
        Column {
            FieldLabel(stringResource(R.string.setup_token))
            SetupField(token, { token = it; test = TestState.Idle }, placeholder = "", secret = true)
        }
        problem?.let { ErrorLine(it) }
        when (val t = test) {
            TestState.Idle -> Unit
            TestState.Testing -> Text(stringResource(R.string.setup_testing), color = JColors.Mute, fontSize = 13.sp)
            is TestState.Ok -> Text(stringResource(R.string.setup_test_ok, t.name, t.version), color = JColors.Green, fontSize = 13.sp)
            is TestState.Failed -> ErrorLine(stringResource(R.string.setup_test_failed, t.message))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            SetupAction(stringResource(R.string.setup_scan), Modifier.weight(1f)) {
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
            SetupAction(stringResource(R.string.setup_test), Modifier.weight(1f), enabled = test != TestState.Testing) { runTest() }
        }
        Box(
            Modifier
                .fillMaxWidth()
                .height(52.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(JColors.Ice)
                .clickable { checked()?.let(onSaved) },
            contentAlignment = Alignment.Center,
        ) {
            Text(stringResource(R.string.save), color = JColors.OnIce, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
        }
    }
}

/**
 * The Keplers the app is paired with: the active one marked, a tap makes another active; Remove asks a second tap.
 */
@Composable
fun KeplerList() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val keplers by remember { Settings.servers(ctx) }.collectAsState(initial = emptyList())
    val active by remember { Settings.activeServer(ctx) }.collectAsState(initial = null)
    var removing by remember { mutableStateOf<String?>(null) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FieldLabel(stringResource(R.string.settings_keplers))
        for (k in keplers) {
            val isActive = k.id == active?.id
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(
                    Modifier.weight(1f).clickable(enabled = !isActive) {
                        removing = null
                        scope.launch { Keplers.activate(ctx, k.id) }
                    },
                ) {
                    Text(k.label, color = JColors.Ink, fontSize = 14.sp)
                    Text(k.url.substringAfter("://"), color = JColors.Mute, fontSize = 11.sp, fontFamily = JFonts.Mono, maxLines = 1)
                    Text(
                        stringResource(if (isActive) R.string.kepler_active else R.string.kepler_choose),
                        color = if (isActive) JColors.Green else JColors.Mute, fontSize = 12.sp,
                    )
                }
                SetupAction(
                    stringResource(if (removing == k.id) R.string.kepler_remove_confirm else R.string.kepler_remove),
                    Modifier.widthIn(min = 96.dp),
                ) {
                    if (removing == k.id) {
                        removing = null
                        scope.launch { Keplers.remove(ctx, k.id) }
                    } else removing = k.id
                }
            }
        }
    }
}

/**
 * What each Kepler may know of where the owner is (Whereabouts). Android is asked only once something other than off is
 * chosen: first for the place, then for it while the app is closed.
 */
@Composable
fun WhereaboutsSettings() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val keplers by remember { Settings.servers(ctx) }.collectAsState(initial = emptyList())
    val home by remember { Settings.home(ctx) }.collectAsState(initial = null)
    var may by remember { mutableStateOf(Whereabouts.may(ctx)) }
    var always by remember { mutableStateOf(Whereabouts.always(ctx)) }
    var finding by remember { mutableStateOf(false) }
    var mark by remember { mutableStateOf(HomeMark.Done) }
    val granted = {
        may = Whereabouts.may(ctx)
        always = Whereabouts.always(ctx)
        KeplerSession.scope.launch { Whereabouts.watch(ctx.applicationContext); Whereabouts.report(ctx.applicationContext) }
        Unit
    }
    LifecycleResumeEffect(Unit) { may = Whereabouts.may(ctx); always = Whereabouts.always(ctx); onPauseOrDispose {} } // back from the phone's settings
    val closedToo = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted() }
    val place = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        granted()
        if (may && !always) closedToo.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
    }
    val shared = keplers.any { it.share != Share.Off }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FieldLabel(stringResource(R.string.where_title))
        Text(stringResource(R.string.where_hint), color = JColors.Mute, fontSize = 12.sp, lineHeight = 17.sp)
        for (k in keplers) {
            if (keplers.size > 1) Text(k.label, color = JColors.Ink, fontSize = 14.sp)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                for ((share, label) in listOf(Share.Off to R.string.where_off, Share.Home to R.string.where_home, Share.Exact to R.string.where_exact)) {
                    val on = k.share == share
                    Box(
                        Modifier.weight(1f).height(46.dp).clip(RoundedCornerShape(12.dp))
                            .background(if (on) JColors.Ice else Color.Transparent)
                            .border(1.dp, if (on) JColors.Ice else JColors.Edge, RoundedCornerShape(12.dp))
                            .selectable(selected = on, role = Role.RadioButton) {
                                KeplerSession.scope.launch { Whereabouts.share(ctx.applicationContext, k.id, share) } // it goes on when the settings close
                                if (share != Share.Off && !Whereabouts.may(ctx)) place.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
                                else if (share != Share.Off && !Whereabouts.always(ctx)) closedToo.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                            },
                        contentAlignment = Alignment.Center,
                    ) { Text(stringResource(label), color = if (on) JColors.OnIce else JColors.Ink, fontSize = 13.sp, fontWeight = FontWeight.Medium) }
                }
            }
        }
        if (shared && !always) {
            Text(stringResource(if (may) R.string.where_open_only else R.string.where_refused), color = JColors.Amber, fontSize = 12.sp, lineHeight = 17.sp)
            SetupAction(stringResource(R.string.where_phone_settings), Modifier.fillMaxWidth()) {
                ctx.startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", ctx.packageName, null)))
            }
        }
        if (shared && may) {
            val says = when { mark == HomeMark.Lost -> R.string.where_lost; mark == HomeMark.Vague -> R.string.where_vague; home == null -> R.string.where_no_home; else -> R.string.where_has_home }
            Text(stringResource(says), color = if (says == R.string.where_has_home) JColors.Mute else JColors.Amber, fontSize = 12.sp, lineHeight = 17.sp)
            SetupAction(stringResource(if (finding) R.string.where_finding else R.string.where_this_is_home), Modifier.fillMaxWidth(), enabled = !finding) {
                finding = true
                scope.launch { try { mark = Whereabouts.setHome(ctx) } finally { finding = false } }
            }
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
    val scope = rememberCoroutineScope()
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
        scope.launch {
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
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FieldLabel(stringResource(R.string.wake_section))
        Text(stringResource(R.string.wake_section_hint), color = JColors.Mute, fontSize = 12.sp, lineHeight = 17.sp)
        for (feature in WakeModels.Feature.entries) {
            val have = feature in features
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(
                        stringResource(if (feature == WakeModels.Feature.Mel) R.string.wake_model_mel else R.string.wake_model_embedding),
                        color = JColors.Ink, fontSize = 14.sp,
                    )
                    Text(
                        stringResource(if (have) R.string.wake_model_imported else R.string.wake_model_missing),
                        color = if (have) JColors.Green else JColors.Mute, fontSize = 12.sp,
                    )
                }
                SetupAction(stringResource(R.string.wake_import), Modifier.widthIn(min = 96.dp)) {
                    importing = feature
                    picker.launch(arrayOf("*/*"))
                }
            }
        }
        FieldLabel(stringResource(R.string.wake_words))
        for (word in words) {
            val isActive = word == active
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(
                    Modifier.weight(1f).clickable(enabled = !isActive) {
                        scope.launch {
                            Settings.setWakeWord(ctx, word)
                            // The listener reads its word when it starts: a running one starts again with the new one.
                            if (WakeWordService.isRunning && !WakeTest.running) {
                                WakeWordService.stop(ctx)
                                WakeWordService.start(ctx)
                            }
                        }
                    },
                ) {
                    Text(word, color = JColors.Ink, fontSize = 14.sp, fontFamily = JFonts.Mono)
                    Text(
                        stringResource(if (isActive) R.string.wake_word_active else R.string.wake_word_choose),
                        color = if (isActive) JColors.Green else JColors.Mute, fontSize = 12.sp,
                    )
                    if (voiced[word] == true) {
                        Text(
                            stringResource(R.string.voice_on), color = JColors.Ice, fontSize = 12.sp,
                            modifier = Modifier.clickable {
                                WakeVerifier.remove(ctx, word)
                                checksSeen++
                            },
                        )
                    }
                }
                SetupAction(stringResource(R.string.wake_voice), Modifier.widthIn(min = 80.dp), enabled = teaching == null && !WakeTest.running) {
                    WakeEnroll.start(ctx, word)
                }
                Spacer(Modifier.width(8.dp))
                SetupAction(stringResource(R.string.wake_word_remove), Modifier.widthIn(min = 80.dp)) { WakeModels.removeWord(ctx, word) }
            }
        }
        SetupAction(stringResource(R.string.wake_word_add), Modifier.fillMaxWidth()) {
            importingWord = true
            picker.launch(arrayOf("*/*"))
        }
        error?.let { ErrorLine(it) }
        teaching?.let { VoiceTeachPanel(it) }
        if (ready && teaching == null) WakeTestPanel()
        if (features.isNotEmpty() || words.isNotEmpty()) {
            SetupAction(stringResource(R.string.wake_remove), Modifier.fillMaxWidth()) { WakeModels.clear(ctx) }
        }
    }
}

/**
 * Teaching a word the owner's voice (WakeEnroll): the step's words, its count and the word's live score, the buttons on.
 */
@Composable
private fun VoiceTeachPanel(s: WakeEnroll.State) {
    val ctx = LocalContext.current
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FieldLabel(stringResource(R.string.voice_teach_title, s.word))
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
                WakeEnroll.Step.Say -> SetupAction(stringResource(R.string.voice_next), Modifier.weight(1f), enabled = s.says >= 5) { WakeEnroll.next(ctx) }
                WakeEnroll.Step.Talk -> SetupAction(stringResource(R.string.voice_next), Modifier.weight(1f), enabled = s.noes >= 150) { WakeEnroll.next(ctx) }
                WakeEnroll.Step.Room -> SetupAction(stringResource(R.string.voice_train), Modifier.weight(1f), enabled = s.noes >= 300) { WakeEnroll.next(ctx) }
                WakeEnroll.Step.Training -> Unit
                WakeEnroll.Step.Done, WakeEnroll.Step.Failed -> SetupAction(stringResource(R.string.voice_close), Modifier.weight(1f)) { WakeEnroll.cancel() }
            }
            if (listening) SetupAction(stringResource(R.string.voice_cancel), Modifier.weight(1f)) { WakeEnroll.cancel() }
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
        FieldLabel(stringResource(R.string.wake_test))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (m in WakeTest.Mode.entries) {
                val on = m == mode
                Box(
                    Modifier
                        .weight(1f)
                        .height(40.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .border(1.dp, if (on) JColors.Ice else JColors.Edge, RoundedCornerShape(12.dp))
                        .clickable(enabled = !running) { mode = m },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        stringResource(if (m == WakeTest.Mode.Say) R.string.wake_test_say else R.string.wake_test_background),
                        color = if (on) JColors.Ice else JColors.Said, fontSize = 13.sp,
                    )
                }
            }
        }
        Text(
            stringResource(if (mode == WakeTest.Mode.Say) R.string.wake_test_say_hint else R.string.wake_test_background_hint),
            color = JColors.Mute, fontSize = 12.sp, lineHeight = 17.sp,
        )
        if (running) {
            SetupAction(stringResource(R.string.wake_test_stop), Modifier.fillMaxWidth()) { WakeWordService.stop(ctx) }
        } else {
            SetupAction(stringResource(R.string.wake_test_start), Modifier.fillMaxWidth()) {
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
            SetupAction(stringResource(R.string.wake_test_copy), Modifier.fillMaxWidth()) {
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
        textStyle = TextStyle(color = JColors.Ink, fontSize = 14.sp, fontFamily = JFonts.Mono),
        cursorBrush = SolidColor(JColors.Ice),
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = if (secret) KeyboardType.Password else keyboard, autoCorrectEnabled = false),
        visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(JColors.Card)
            .border(1.dp, JColors.Edge, RoundedCornerShape(10.dp))
            .padding(horizontal = 12.dp, vertical = 13.dp),
        decorationBox = { inner ->
            if (value.isEmpty() && placeholder.isNotEmpty()) Text(placeholder, color = JColors.Placeholder, fontSize = 14.sp, fontFamily = JFonts.Mono)
            inner()
        },
    )
}

@Composable
fun SetupAction(label: String, modifier: Modifier, enabled: Boolean = true, onClick: () -> Unit) {
    Box(
        modifier
            .height(46.dp)
            .clip(RoundedCornerShape(12.dp))
            .border(1.dp, if (enabled) JColors.Edge else Color.Transparent, RoundedCornerShape(12.dp))
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = if (enabled) JColors.Ink else JColors.Dim, fontSize = 14.sp, fontWeight = FontWeight.Medium)
    }
}
