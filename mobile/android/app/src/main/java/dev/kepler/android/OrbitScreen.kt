package dev.kepler.android

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * The orbit tabs: the server's own orbit page (the one a desktop browser gets) in a WebView, loaded straight from the
 * server — `<base>/orbit?transport=app&token=…` once, which answers with a session cookie and a redirect; every request
 * of the page after that carries the cookie. In `transport=app` the page talks to the server itself (SSE + POST); the
 * app adds only what a page cannot do (KeplerHost): the device's speech recognition, the photo picker, links in the
 * browser, the clipboard, the app's settings.
 *
 * The page belongs to the activity, not to a layout: [rememberOrbit] keeps it, [OrbitTab] places it wherever the layout
 * puts the orbit's tabs — rotation, the desk display and the tablet's rail move its WebView, never rebuild it.
 */
@Composable
fun OrbitTab(orbit: Orbit, shown: Boolean) {
    val web = orbit.web
    // Back: the page's, while a detail shows (a chat, a Teams chat, on-call, a story) — never Esc, which stops a working
    // session's turn.
    BackHandler(enabled = shown && web != null && orbit.chrome.detail) {
        web?.view?.evaluateJavascript("window.keplerTouch && keplerTouch.back()", null)
    }
    Box(Modifier.fillMaxSize()) {
        // Out of the layout it was in (the one before a rotation, the desk display's return) and into this one; released,
        // it stays alive unless the orbit let it go (destroyed once it is out — a WebView destroyed inside its layout can
        // leave the window black).
        if (web != null) key(web) {
            AndroidView(
                factory = { web.view.also { v -> (v.parent as? ViewGroup)?.removeView(v) } },
                modifier = Modifier.fillMaxSize(),
                update = { it.visibility = if (shown) View.VISIBLE else View.INVISIBLE },
                onRelease = { if (web.gone) web.destroy() },
            )
        }
        if (shown) {
            val error = orbit.error
            when {
                error != null -> OrbitMessage(error, retry = { orbit.reload() }, settings = { orbit.settings() })
                !orbit.loaded -> OrbitMessage(stringResource(R.string.orbit_loading), retry = null, settings = null)
            }
        }
    }
}

@Composable
private fun OrbitMessage(text: String, retry: (() -> Unit)?, settings: (() -> Unit)?) {
    Box(Modifier.fillMaxSize().background(JColors.Bg), contentAlignment = Alignment.Center) {
        Column(Modifier.widthIn(max = 420.dp).padding(24.dp), verticalArrangement = Arrangement.spacedBy(14.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(text, color = JColors.Mute, fontFamily = JFonts.Sans, fontSize = 14.sp)
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                settings?.let { OutlinedButton(onClick = it) { Text(stringResource(R.string.settings), color = JColors.Ink) } }
                retry?.let {
                    Button(colors = ButtonDefaults.buttonColors(containerColor = JColors.Ice, contentColor = JColors.OnIce), onClick = it) {
                        Text(stringResource(R.string.retry))
                    }
                }
            }
        }
    }
}

/** What the activity's composition asks of the orbit now (rememberOrbit). */
internal class OrbitNow(
    val dest: String, val shown: Boolean,
    val onChrome: (OrbitChrome) -> Unit, val onSettings: () -> Unit, val choose: (ValueCallback<Array<Uri>>, Intent) -> Unit,
)

/**
 * The orbit page of this activity, outside its layouts: made as soon as the app shows, behind the voice tab too
 * (hidden, the page told so — it shows the moment a tab is tapped). A new [server] makes a new page. [shown]: an orbit
 * tab on screen (not the voice tab, not the desk display). [onChrome]: what the page says of itself.
 */
@Composable
fun rememberOrbit(
    server: ServerConfig, dest: String, reselect: Int, shown: Boolean,
    onChrome: (OrbitChrome) -> Unit, onSettings: () -> Unit,
): Orbit {
    val ctx = LocalContext.current
    // The page's file input (the chat's paper clip: photos): the system's picker, its choice back to the page.
    var choosing by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val data = r.data
        val uris = if (r.resultCode != Activity.RESULT_OK || data == null) null
            else data.clipData?.let { c -> Array(c.itemCount) { c.getItemAt(it).uri } } ?: data.data?.let { arrayOf(it) }
        choosing?.onReceiveValue(uris)
        choosing = null
    }
    val choose = { callback: ValueCallback<Array<Uri>>, intent: Intent ->
        choosing?.onReceiveValue(null) // a picker still open: it lets go
        choosing = callback
        picker.launch(intent)
    }
    val now = rememberUpdatedState(OrbitNow(dest, shown, onChrome, onSettings, choose))
    val orbit = remember(server) { Orbit(ctx, server, now) }
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner, orbit) {
        val observer = LifecycleEventObserver { _, ev ->
            when (ev) {
                Lifecycle.Event.ON_START -> orbit.start()
                Lifecycle.Event.ON_STOP -> orbit.stop()
                else -> {}
            }
        }
        owner.lifecycle.addObserver(observer)
        onDispose {
            owner.lifecycle.removeObserver(observer)
            orbit.close()
        }
    }
    LaunchedEffect(orbit, shown) { orbit.pace() }
    val web = orbit.web
    // The app's tab says where the page goes (keplerTouch.go), the page says where it is (chrome): a place the page went
    // to by itself (a session opened) is not sent back to it. The tab tapped again: back to its first screen.
    LaunchedEffect(web, dest, reselect) {
        if (web != null && (reselect != orbit.reselected || dest != orbit.fromPage)) web.view.evaluateJavascript("window.keplerTouch && keplerTouch.go('$dest')", null)
        orbit.reselected = reselect
    }
    return orbit
}

/** The orbit page: its WebView, whether it loaded, why not, what it said of itself. Main thread only. */
class Orbit internal constructor(internal val ctx: Context, private val server: ServerConfig, private val now: State<OrbitNow>) {
    var web by mutableStateOf<OrbitWeb?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var loaded by mutableStateOf(false)
        private set
    var chrome by mutableStateOf(OrbitChrome())
        private set
    // Where the page said it is (chrome): a place it went to by itself is not sent back to it.
    internal var fromPage: String? = null
    // The last tab tapped again that the page went back for.
    internal var reselected = 0
    // The app in front (ON_START to ON_STOP).
    private var started = false

    /** The page's first address: the token exchanged for the session cookie (the server redirects to the page). */
    internal val entryUrl: String = Uri.parse("${server.url}/orbit").buildUpon()
        .appendQueryParameter("transport", "app")
        .appendQueryParameter("token", server.token)
        .build().toString()
    private val origin = originOf(Uri.parse(server.url))

    internal val dest get() = now.value.dest
    internal fun choose(callback: ValueCallback<Array<Uri>>, intent: Intent) = now.value.choose(callback, intent)
    fun settings() = now.value.onSettings()

    /** A link within the server's origin stays in the page; anything else goes to the browser. */
    internal fun ownOrigin(u: Uri): Boolean = originOf(u) == origin

    private fun originOf(u: Uri) = Triple(u.scheme?.lowercase(), u.host?.lowercase(), u.port)

    /** On screen: the orbit's tab shown, the app in front. */
    private val live get() = started && now.value.shown

    internal fun start() {
        started = true
        if (web == null) web = OrbitWeb(ctx, this)
        pace()
    }

    internal fun stop() {
        started = false
        pace()
    }

    /** The page to the front or away: the page says so to the server (its streams rest), the WebView pauses. */
    internal fun pace() = web?.pace(live)

    /** The page again from its first address (a new cookie too): the page's own reload button, Retry. */
    fun reload() {
        error = null
        val w = web
        if (w == null) { web = OrbitWeb(ctx, this); pace(); return }
        w.view.loadUrl(entryUrl)
    }

    internal fun loaded(w: OrbitWeb) {
        if (w !== web) return
        loaded = true
        fromPage = null
        w.view.evaluateJavascript("window.keplerTouch && keplerTouch.go('$dest')", null)
        w.view.evaluateJavascript("window.keplerOrbit && keplerOrbit.visible(${w.live == true})", null)
    }

    internal fun broke(w: OrbitWeb, why: String) {
        if (w !== web) return
        Log.w(TAG, "the orbit page did not load: $why")
        error = why
    }

    // What the page says of itself: its place, a detail or not, the bar's counts.
    internal fun chrome(w: OrbitWeb, json: String) {
        if (w !== web) return
        val c = runCatching { chromeOf(json) }.getOrNull() ?: return
        chrome = c
        fromPage = c.dest
        now.value.onChrome(c)
    }

    // A WebView whose renderer went can do nothing more: out of its layout and destroyed at once, a new one in its place.
    internal fun renderGone(w: OrbitWeb, crashed: Boolean) {
        Log.w(TAG, "the orbit's renderer ${if (crashed) "crashed" else "was killed"}: a new page")
        w.dictation.cancel()
        w.gone = true
        w.destroy()
        if (w !== web) return
        loaded = false
        web = if (started) OrbitWeb(ctx, this) else null
        pace()
    }

    /** The page gone (the activity's end, a new server): its WebView destroyed. */
    internal fun close() {
        web?.let { w -> w.dictation.cancel(); w.gone = true; if (!w.view.isAttachedToWindow) w.destroy() }
        web = null
    }

    private companion object {
        const val TAG = "KeplerOrbit"
    }
}

/**
 * What the orbit's page says of itself (media/orbit.js reportChrome): the place it shows (sessions, teams, backlog —
 * the app's tab follows it), whether a detail shows (a chat, on-call, a story: the phone's bar goes, Back goes
 * to the page), the bar's counts, whether Kepler's setup is not finished yet (locked: the page waits, no tabs), and
 * what this server has: on-call, Teams chats, a backlog (their tabs only then).
 */
data class OrbitChrome(val dest: String = "sessions", val detail: Boolean = false, val locked: Boolean = false, val oncall: Boolean = false, val teams: Boolean = false, val backlog: Boolean = false, val badges: Map<String, Int> = emptyMap())

private fun chromeOf(json: String): OrbitChrome {
    val o = Json.parseToJsonElement(json).jsonObject
    return OrbitChrome(
        dest = o["dest"]?.jsonPrimitive?.content ?: "sessions",
        detail = o["detail"]?.jsonPrimitive?.booleanOrNull ?: false,
        locked = o["locked"]?.jsonPrimitive?.booleanOrNull ?: false,
        oncall = o["oncall"]?.jsonPrimitive?.booleanOrNull ?: false,
        teams = o["teams"]?.jsonPrimitive?.booleanOrNull ?: false,
        backlog = o["backlog"]?.jsonPrimitive?.booleanOrNull ?: false,
        badges = o["badges"]?.jsonObject?.mapValues { it.value.jsonPrimitive.intOrNull ?: 0 } ?: emptyMap(),
    )
}

/**
 * A WebView whose page counts as seen while [awake], the screen off or not: of an unseen page Android stops the timers,
 * and with them its way back to the server after a break in the network (SessionVoice).
 */
class AwakeWebView(ctx: Context) : WebView(ctx) {
    var awake = false
        set(on) {
            if (field == on) return
            field = on
            super.onWindowVisibilityChanged(if (on) VISIBLE else windowVisibility)
        }

    override fun onWindowVisibilityChanged(visibility: Int) = super.onWindowVisibilityChanged(if (awake) VISIBLE else visibility)
}

/** The page's WebView, its dictation. Main thread only. */
@SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
class OrbitWeb internal constructor(ctx: Context, orbit: Orbit) {
    val view = AwakeWebView(ctx)
    // Dictation answers into this page.
    internal val dictation = Dictation(ctx) { d -> view.post { view.evaluateJavascript("window.keplerOrbit && keplerOrbit.dictation($d)", null) } }
    private val script = { js: String -> view.post { if (!destroyed) view.evaluateJavascript(js, null) }; Unit }
    // Seen or not, as the page was told last (null: not yet).
    var live: Boolean? = null
        private set
    // Let go by the orbit: destroyed once out of the layout.
    internal var gone = false
    private var destroyed = false

    init {
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(view, false)
        }
        view.apply {
            layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            setBackgroundColor(0xFF020309.toInt())
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true // the page keeps its state (seats, labels, filters) in localStorage
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            webViewClient = object : WebViewClient() {
                // The server's own pages stay here (its redirect after the token too); a link out goes to the browser.
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val u = request.url
                    if (orbit.ownOrigin(u)) return false
                    if (u.scheme == "http" || u.scheme == "https") ctx.startActivity(Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    return true
                }
                override fun onPageFinished(view: WebView, url: String) = orbit.loaded(this@OrbitWeb)
                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                    if (request.isForMainFrame) orbit.broke(this@OrbitWeb, ctx.getString(R.string.orbit_unreachable, error.description))
                }
                override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                    if (!request.isForMainFrame) return
                    val why = when (response.statusCode) {
                        401, 403 -> ctx.getString(R.string.orbit_refused)
                        else -> ctx.getString(R.string.orbit_http, response.statusCode)
                    }
                    orbit.broke(this@OrbitWeb, why)
                }
                // Its renderer gone — the app's WebViews share one; killed for memory in the background, or crashed: the
                // app lives on, this WebView goes and the orbit makes a new one (Orbit.renderGone).
                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                    orbit.renderGone(this@OrbitWeb, detail.didCrash())
                    return true
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                    orbit.choose(callback, params.createIntent().putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE))
                    return true
                }
                override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                    if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) Log.w("KeplerOrbit", "page: ${m.message()} (${m.sourceId()}:${m.lineNumber()})")
                    return true
                }
            }
            SessionVoice.page = script
            addJavascriptInterface(OrbitBridge(ctx, dictation, orbit, this@OrbitWeb), "KeplerHost")
            loadUrl(orbit.entryUrl)
        }
    }

    /**
     * To the front or away: the page says so to the server (its streams rest), the WebView pauses (no frame drawn
     * unseen). Away — the desk display, the app in the background, the voice tab — a dictation into it ends: the mic
     * does not listen on for a page nobody sees. A session's voice on it goes on (SessionVoice): the page runs, unseen.
     */
    internal fun pace(on: Boolean) {
        if (live == on) return
        live = on
        if (on) { view.onResume(); view.evaluateJavascript("window.keplerOrbit && keplerOrbit.visible(true)", null) }
        else { dictation.cancel(); view.evaluateJavascript("window.keplerOrbit && keplerOrbit.visible(false)", null); if (SessionVoice.mode == SessionVoice.Mode.Off) view.onPause() }
    }

    /** The page's word on a session's voice; switched off while nobody sees the page, it rests now. */
    internal fun voice(ctx: Context, mode: String, title: String) {
        SessionVoice.set(ctx, mode, title)
        view.awake = SessionVoice.mode != SessionVoice.Mode.Off
        if (SessionVoice.mode == SessionVoice.Mode.Off && live == false) view.onPause()
    }

    internal fun destroy() {
        if (destroyed) return
        destroyed = true
        if (SessionVoice.page === script) { SessionVoice.page = null; SessionVoice.set(view.context, "", ""); SessionSound.stop() }
        (view.parent as? ViewGroup)?.removeView(view)
        view.destroy()
    }
}

/** What the page (media/host-client.js, transport "app") asks of the app. Called on the WebView's binder thread. */
private class OrbitBridge(private val ctx: Context, private val dictation: Dictation, private val orbit: Orbit, private val web: OrbitWeb) {
    private val main = Handler(Looper.getMainLooper())

    /** Where the page is, a detail or not, the bar's counts (media/orbit.js reportChrome, as JSON). */
    @JavascriptInterface fun chrome(json: String) = main.post { orbit.chrome(web, json) }

    /** The page's gear: the app's settings. */
    @JavascriptInterface fun settings() = main.post { orbit.settings() }

    @JavascriptInterface fun copy(text: String) = main.post {
        (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText(ctx.getString(R.string.app_name), text))
    }

    @JavascriptInterface fun openUrl(url: String) {
        val u = Uri.parse(url)
        if (u.scheme == "http" || u.scheme == "https") main.post { ctx.startActivity(Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }

    /** The page drew its first real screen (once per load). */
    @JavascriptInterface fun painted() = main.post { Log.i("KeplerOrbit", "page painted") }

    /** The page's reload button: the page again from its first address. */
    @JavascriptInterface fun reload() = main.post { orbit.reload() }

    /** A session's voice on this device: "talk", "hands" (its microphone too) or "" for off. */
    @JavascriptInterface fun voice(mode: String, title: String) = main.post { web.voice(ctx.applicationContext, mode, title) }

    /** Its sound: "load" a sentence (base64), "play", "pause", "volume" (0 to 1); its end comes to keplerOrbit.voiceEnded(). */
    @JavascriptInterface fun sound(action: String, data: String) = main.post { SessionSound.order(ctx.applicationContext, action, data) }

    @JavascriptInterface fun dictate(action: String) = main.post {
        when (action) {
            "start" -> dictation.start()
            "stop" -> dictation.stop()
            else -> dictation.cancel()
        }
    }
}
