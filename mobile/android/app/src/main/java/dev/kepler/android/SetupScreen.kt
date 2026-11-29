package dev.kepler.android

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
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import kotlinx.coroutines.CancellationException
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
 * The optional wake word: the three openWakeWord models, imported from files (WakeModels). The wake-word toggle shows
 * on the voice tab only while all three are there.
 */
@Composable
fun WakeWordSettings() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val present by WakeModels.present.collectAsState()
    var importing by remember { mutableStateOf<WakeModels.Kind?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val kind = importing
        importing = null
        if (uri == null || kind == null) return@rememberLauncherForActivityResult
        scope.launch {
            error = try {
                WakeModels.import(ctx, kind, uri)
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
        for (kind in WakeModels.Kind.entries) {
            val label = stringResource(
                when (kind) {
                    WakeModels.Kind.Wake -> R.string.wake_model_wake
                    WakeModels.Kind.Mel -> R.string.wake_model_mel
                    WakeModels.Kind.Embedding -> R.string.wake_model_embedding
                },
            )
            val have = kind in present
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(label, color = JColors.Ink, fontSize = 14.sp)
                    Text(
                        stringResource(if (have) R.string.wake_model_imported else R.string.wake_model_missing),
                        color = if (have) JColors.Green else JColors.Mute, fontSize = 12.sp,
                    )
                }
                SetupAction(stringResource(R.string.wake_import), Modifier.widthIn(min = 96.dp)) {
                    importing = kind
                    picker.launch(arrayOf("*/*"))
                }
            }
        }
        error?.let { ErrorLine(it) }
        if (present.isNotEmpty()) {
            SetupAction(stringResource(R.string.wake_remove), Modifier.fillMaxWidth()) { WakeModels.clear(ctx) }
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
