package dev.kepler.android

import android.annotation.SuppressLint
import android.util.Base64
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** What the avatar page shows: KeplerAvatar.setState({mode, text, dnd}) plus host-side dimming. */
data class AvatarState(val mode: String, val text: String, val dnd: Boolean, val dim: Float)

private class AvatarBridge {
    // Polled by the page's rAF loop ~30x/s.
    @JavascriptInterface
    fun level(): Float = LevelMeter.current()
}

private class AvatarHost {
    var view: WebView? = null
    var loaded = false
    var state: AvatarState? = null
    private var pushed: AvatarState? = null
    // The mascot's look from the server: its name ("base": the bundled sprite) and, for another, its data URL.
    var look = "base"
    var sprite: String? = null
    private var pushedSprite: String? = null
    // Drawn only while the app is in front and the figure in sight: kept at 1 dp on the other tabs, its loop went on at
    // 60 fps and held the tablet's WebView renderer at ~90 % CPU (2026-10-31). A paused WebView's page is hidden, so its
    // requestAnimationFrame stops.
    var resumed = true
    var shown = true
    private var running: Boolean? = null

    fun pace() {
        val wv = view ?: return
        val run = resumed && shown
        if (run == running) return
        running = run
        if (run) wv.onResume() else wv.onPause()
    }

    fun push() {
        val wv = view ?: return
        if (loaded && sprite != pushedSprite) {
            pushedSprite = sprite
            wv.evaluateJavascript("window.KeplerAvatar && KeplerAvatar.setSprite(${sprite?.let { "'$it'" } ?: "null"})", null)
        }
        val s = state ?: return
        if (!loaded || s == pushed) return
        pushed = s
        val json = buildJsonObject {
            put("mode", s.mode)
            put("text", s.text)
            put("dnd", s.dnd)
            put("dim", s.dim)
        }
        wv.evaluateJavascript("window.hostState && hostState($json)", null)
    }

    fun reload() {
        loaded = false
        pushed = null
        pushedSprite = null
        running = null
    }
}

/**
 * The assistant's figure (avatar.js from the VS Code extension, canvas 2D) in a
 * WebView. Assets only — no network: a look from the server comes in as a data URL. Touches are left to the Compose
 * layer on top.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun AvatarView(state: AvatarState, shown: Boolean, modifier: Modifier = Modifier) {
    val host = remember { AvatarHost() }
    // Its WebView's count: a new one after the renderer went.
    var made by remember { mutableIntStateOf(0) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val app = LocalContext.current.applicationContext

    // The look a plugin gave the mascot (api/mascot.js): asked every 5 minutes, sent only when it changed. A failed
    // read keeps the look the figure has.
    LaunchedEffect(Unit) {
        while (true) {
            try {
                Server.mascotSprite(Server.config(app), host.look)?.let { m ->
                    host.look = m.name
                    host.sprite = if (m.name == "base") null else "data:${m.type};base64," + Base64.encodeToString(m.bytes, Base64.NO_WRAP)
                    host.push()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: NoServerException) {
                // not set up yet: the bundled look
            } catch (e: Exception) {
                Log.w("AvatarView", "the mascot's look was not read", e)
            }
            delay(5 * 60_000L)
        }
    }

    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> { host.resumed = true; host.pace() }
                Lifecycle.Event.ON_PAUSE -> { host.resumed = false; host.pace() }
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }

    key(made) { AndroidView(
        modifier = modifier,
        factory = { ctx ->
            WebView(ctx).apply {
                // Without explicit MATCH_PARENT the page lays out wrap-content style (html height 0).
                layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                setBackgroundColor(0xFF070A12.toInt())
                settings.javaScriptEnabled = true
                settings.blockNetworkLoads = true
                settings.allowContentAccess = false
                isVerticalScrollBarEnabled = false
                isHorizontalScrollBarEnabled = false
                overScrollMode = View.OVER_SCROLL_NEVER
                isFocusable = false
                addJavascriptInterface(AvatarBridge(), "KeplerHost")
                webChromeClient = object : WebChromeClient() {
                    override fun onConsoleMessage(msg: ConsoleMessage): Boolean {
                        Log.d("AvatarView", "${msg.messageLevel()}: ${msg.message()} (${msg.sourceId()}:${msg.lineNumber()})")
                        return true
                    }
                }
                webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView, url: String) {
                        Log.d("AvatarView", "page loaded: $url")
                        host.loaded = true
                        host.push()
                    }

                    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                        Log.e("AvatarView", "load failed: ${request.url} → ${error.errorCode} ${error.description}")
                    }

                    // Stay on the avatar page.
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

                    // The renderer gone — the app's WebViews share one (the orbit's pages kept with it), killed for memory in
                    // the background, or crashed: the app lives on, this WebView goes, a new one draws the figure.
                    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                        Log.w("AvatarView", "renderer gone (crashed: ${detail.didCrash()}): a new WebView")
                        host.view = null
                        (view.parent as? ViewGroup)?.removeView(view)
                        view.destroy()
                        made++
                        return true
                    }
                }
                host.view = this
                host.reload()
                loadUrl("file:///android_asset/avatar/index.html")
            }
        },
        update = {
            host.state = state
            host.shown = shown
            host.pace()
            host.push()
        },
        onRelease = { wv ->
            // Not one whose renderer went: destroyed already, a new one in its place.
            if (host.view === wv) {
                host.view = null
                wv.destroy()
            }
        },
    ) }
}
