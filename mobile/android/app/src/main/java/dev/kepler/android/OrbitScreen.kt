package dev.kepler.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaRecorder
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS
import android.util.Base64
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
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import java.io.IOException

/**
 * The orbit tabs: the server's own orbit page (the one a desktop browser gets) in a WebView, loaded straight from the
 * server — `<base>/orbit?transport=app&token=…` once, which answers with a session cookie and a redirect; every request
 * of the page after that carries the cookie. In `transport=app` the page talks to the server itself (SSE + POST); the
 * app adds only what a page cannot do (KeplerHost): the device's speech recognition, the photo picker, links in the
 * browser, the clipboard, the app's settings.
 *
 * The page belongs to the activity, not to a layout: [rememberOrbits] keeps it, [OrbitTab] places it wherever the layout
 * puts the orbit's tabs — rotation, the desk display and the tablet's rail move its WebView, never rebuild it. The pages
 * of the other Keplers lie behind the main one's ([Orbits]); on Teams and the backlog the page of the Kepler the app is
 * on shows.
 */
@Composable
fun OrbitTab(orbits: Orbits, shown: Boolean) {
    val front = orbits.front
    // Back: the page's, while a detail shows (a chat, a Teams chat, a story) — never Esc, which stops a working
    // session's turn.
    BackHandler(enabled = shown && front.web != null && orbits.chrome.detail) {
        front.web?.view?.evaluateJavascript("window.keplerTouch && keplerTouch.back()", null)
    }
    Box(Modifier.fillMaxSize()) {
        for (orbit in listOf(orbits.main) + orbits.guests) key(orbit) { OrbitPage(orbit, shown && orbit === front) }
        if (shown && (front === orbits.main || front === orbits.placed)) {
            val error = front.error
            when {
                error != null -> OrbitMessage(error, retry = { front.reload() }, settings = { front.settings() })
                !front.loaded -> OrbitMessage(stringResource(R.string.orbit_loading), retry = null, settings = null)
            }
        }
    }
}

@Composable
private fun OrbitPage(orbit: Orbit, front: Boolean) {
    val web = orbit.web
    Box(Modifier.fillMaxSize().zIndex(if (front) 1f else 0f)) {
        // Out of the layout it was in (the one before a rotation, the desk display's return) and into this one; released,
        // it stays alive unless the orbit let it go (destroyed once it is out — a WebView destroyed inside its layout can
        // leave the window black).
        if (web != null) key(web) {
            AndroidView(
                factory = { web.view.also { v -> (v.parent as? ViewGroup)?.removeView(v) } },
                modifier = Modifier.fillMaxSize(),
                update = { it.front = front },
                onRelease = { if (web.gone) web.destroy() },
            )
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

/** What the activity's composition asks of the orbit now (rememberOrbits). */
internal class OrbitNow(
    val dest: String, val shown: Boolean,
    val onChrome: (OrbitChrome) -> Unit, val onSettings: () -> Unit, val choose: (ValueCallback<Array<Uri>>, Intent) -> Unit,
)

/**
 * The orbit pages of this activity, outside its layouts: one for each Kepler of [keplers]. The main one carries the list
 * of all their sessions: the one the app was on as it opened, as long as it is paired; made as soon as the app shows,
 * behind the voice tab too (hidden, the page told so — it shows the moment a tab is tapped). [self]: the Kepler the app is
 * on now — [server] is its address —, whose Teams and backlog show; another one chosen builds no page anew. [shown]: an
 * orbit tab on screen (not the voice tab, not the desk display). [onChrome]: what the pages say of themselves.
 */
@Composable
fun rememberOrbits(
    server: ServerConfig, self: SavedServer?, keplers: List<SavedServer>, dest: String, reselect: Int, shown: Boolean,
    onChrome: (OrbitChrome) -> Unit, onSettings: () -> Unit,
): Orbits {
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
    var host by remember { mutableStateOf(server) }
    LaunchedEffect(keplers, server) { if (keplers.isNotEmpty() && keplers.none { it.config == host }) host = server }
    // The main Kepler not reachable as the app opens (asleep): another one's page shows the list until it answers.
    var standIn by remember(host) { mutableStateOf<SavedServer?>(null) }
    val tried = remember(host) { mutableSetOf<String>() }
    val others by rememberUpdatedState(keplers.filter { it.config != host })
    val orbits = remember(host, standIn) {
        Orbits(ctx, standIn?.config ?: host, now, standsIn = standIn != null,
            onLost = { standIn?.let { tried += it.id }; standIn = others.firstOrNull { it.id !in tried } },
            onMainBack = { tried.clear(); standIn = null })
    }
    LaunchedEffect(orbits, keplers) { keplers.firstOrNull { it.config == host }?.let { orbits.paired(standIn ?: it, it, keplers) } }
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner, orbits) {
        val observer = LifecycleEventObserver { _, ev ->
            when (ev) {
                Lifecycle.Event.ON_START -> orbits.start()
                Lifecycle.Event.ON_STOP -> orbits.stop()
                else -> {}
            }
        }
        owner.lifecycle.addObserver(observer)
        onDispose {
            owner.lifecycle.removeObserver(observer)
            orbits.close()
        }
    }
    LaunchedEffect(shown) { tried.clear() }
    LaunchedEffect(orbits, shown) {
        orbits.pace()
        while (shown) { delay(RETRY_MS); orbits.retry() }
    }
    // The app's tab and its Kepler say which page shows and where it goes (keplerTouch.go), the page says where it is
    // (chrome): a place the page went to by itself (a session opened) is not sent back to it. The tab tapped again: back
    // to its first screen.
    val page = orbits.pageFor(dest, self?.id)
    LaunchedEffect(orbits, page, page.web, dest, reselect) {
        if (dest == Tab.Assistant.dest) orbits.reselected = reselect else if (page.web != null) orbits.show(page, dest, reselect)
    }
    return orbits
}

private const val RETRY_MS = 30_000L

/**
 * The orbit's pages: [main], the active Kepler's, and behind it one for each other Kepler the app is paired with. Such a
 * guest says what its Kepler has (media/keplers.js), [tell] gives it to the main page, whose list shows the sessions of
 * all; what the owner taps on one of a guest's goes back to its page ([act]), which comes to the front for a chat, a
 * sheet or a dialog and goes behind again when that is over. Its sessions' voice is its page's too (SessionVoice.Seat).
 * A guest that cannot be reached only takes its own sessions off the list; when it is the active Kepler as the app opens,
 * another one's page stands in for it ([standsIn], [onLost]) until it is back ([onMainBack]). Teams and the backlog are
 * each Kepler's own: the page of the one the app is on comes to the front for them ([pageFor], [placed]). Main thread only.
 */
class Orbits internal constructor(
    private val ctx: Context, server: ServerConfig, private val now: State<OrbitNow>,
    internal val standsIn: Boolean, internal val onLost: () -> Unit, private val onMainBack: () -> Unit,
) {
    val main = Orbit(ctx, server, now, this, null)
    var guests by mutableStateOf<List<Orbit>>(emptyList())
        private set
    var front by mutableStateOf(main)
        private set
    /** The guest whose Teams or backlog shows, the app being on its Kepler; null: the main page has the tab. */
    var placed by mutableStateOf<Orbit?>(null)
        private set
    private val pages get() = listOf(main) + guests
    /**
     * What the app's bar follows: the word of the page with the tab; a guest in front of the list is a detail. A tab is
     * there when any Kepler has what it shows, Teams' count is all of theirs.
     */
    val chrome: OrbitChrome get() {
        val c = placed?.chrome ?: if (front === main) main.chrome else main.chrome.copy(detail = true)
        return c.copy(
            locked = main.chrome.locked, teams = pages.any { it.chrome.teams }, backlog = pages.any { it.chrome.backlog },
            badges = main.chrome.badges + ("teams" to pages.sumOf { it.chrome.badges["teams"] ?: 0 }),
        )
    }
    private var self: SavedServer? = null
    private var active: SavedServer? = null
    private var started = false
    private var told: String? = null
    private val handler = Handler(Looper.getMainLooper())

    /** [host]: whose page the main one is; [active]: the Kepler the app is on, the same unless [host] stands in. */
    internal fun paired(host: SavedServer, active: SavedServer, all: List<SavedServer>) {
        self = host
        this.active = active
        val was = guests
        guests = all.filter { it.id != host.id }.map { s ->
            was.firstOrNull { it.kepler?.id == s.id && it.kepler?.config == s.config }?.also { it.kepler = s } ?: Orbit(ctx, s.config, now, this, s)
        }
        was.filter { it !in guests }.forEach { it.close() }
        if (front !== main && front !in guests) { front = main; placed = null }
        startGuests()
        tell()
    }

    internal fun start() { started = true; main.start(); startGuests() }
    internal fun stop() { started = false; main.stop(); guests.forEach { it.stop() } }
    internal fun pace() { main.pace(); guests.forEach { it.pace() } }
    internal fun close() { main.close(); guests.forEach { it.close() }; handler.removeCallbacksAndMessages(null) }
    internal fun retry() = (guests + main).filter { it.error != null }.forEach { it.reload() }

    // The main page first: it is what the owner waits for.
    private fun startGuests() { if (started && main.loaded) guests.forEach { it.start() } }

    /** Back to the main page: the one in front goes to its list. */
    internal fun toMain() {
        if (front === main) return
        front.go(Tab.Sessions.dest)
        front = main
        placed = null
    }

    /** A guest in front that is on Teams or the backlog (its settings closed again, say) has that tab. */
    internal fun place(guest: Orbit) { if (guest === front && guest.fromPage != Tab.Sessions.dest) placed = guest }

    /**
     * Whose page has the tab [dest], the app being on the Kepler [id]: the sessions of all are the main one's; Teams and the
     * backlog are that Kepler's, or, when it has none, the first's that does. One that sleeps or still loads counts with
     * what it had last ([Offers]).
     */
    internal fun pageFor(dest: String, id: String?): Orbit {
        if (dest == Tab.Sessions.dest || dest == Tab.Assistant.dest) return main
        val chosen = if (self?.id == id) main else guests.firstOrNull { it.kepler?.id == id } ?: main
        return if (chosen.chrome.offers(dest)) chosen else pages.firstOrNull { it.chrome.offers(dest) } ?: chosen
    }

    // The taps on the tab that shows already, as many as were heard: the voice tab's count, too.
    internal var reselected = 0

    /** The app's tab [dest], on [page]; [reselect] counts the taps on the tab that shows already. */
    internal fun show(page: Orbit, dest: String, reselect: Int) {
        val again = reselect != reselected
        reselected = reselect
        val step = moveTo(dest, again, front === page, front.fromPage, front.chrome.detail, page.fromPage)
        if (step.follow) { if (page === main) placed = null; return }
        if (step.leave) front.go(Tab.Sessions.dest)
        front = page
        placed = page.takeIf { it !== main }
        if (step.go) page.go(dest)
    }

    /** What [page] says of itself, for the app: only the page with the tab moves the tab. */
    internal fun said(page: Orbit) = now.value.onChrome(if (page === front || page === placed) chrome else chrome.copy(dest = now.value.dest))

    internal fun loaded(orbit: Orbit) {
        if (orbit === main) { told = null; startGuests() }
        else handler.postDelayed({ tell() }, OLD_MS + 500) // said nothing till then: an older Kepler
        tell()
    }

    /** A guest's page wants to be seen, or no more. */
    internal fun front(guest: Orbit, on: Boolean) {
        if (guest === placed) return // it has the tab, detail or not
        if (on && guest in guests) front = guest else if (!on && front === guest) front = main
    }

    /** What the owner tapped in the main page on a guest's session. */
    internal fun act(id: String, act: String) {
        val a = runCatching { Json.parseToJsonElement(act).jsonObject }.getOrNull() ?: return
        guests.firstOrNull { it.kepler?.id == id }?.web?.view?.evaluateJavascript("window.keplerOrbit && keplerOrbit.act && keplerOrbit.act(JSON.parse(${JsonPrimitive(a.toString())}))", null)
    }

    /** A station of a Kepler's page, where it is at work (a tap on its message), once that page is there. */
    internal suspend fun open(place: Place) {
        val page = withTimeoutOrNull(PLACE_MS) {
            var o: Orbit?
            do { delay(300); o = if (self?.id == place.server) main else guests.firstOrNull { it.kepler?.id == place.server } } while (o?.loaded != true)
            o
        } ?: return
        if (page === main) toMain() // another Kepler's page may lie over it
        val act = buildJsonObject { put("do", "station"); put("id", place.station); put("at", "busy") }.toString()
        page.web?.view?.evaluateJavascript("window.keplerOrbit && keplerOrbit.act && keplerOrbit.act(JSON.parse(${JsonPrimitive(act)}))", null)
    }

    internal fun rename(id: String, name: String) {
        CoroutineScope(Dispatchers.Main).launch { Settings.setServerName(ctx.applicationContext, id, name.trim().take(24)) }
    }

    /** The name a Kepler goes by here: two assistants of one name have their computer's beside it. */
    internal fun nameOf(k: SavedServer): String {
        val all = listOfNotNull(self) + guests.mapNotNull { it.kepler }
        if (all.count { it.label == k.label } < 2) return k.label
        val host = Uri.parse(k.url).host.orEmpty()
        return "${k.label} · ${if (host.all { it.isDigit() || it == '.' }) host else host.substringBefore('.')}"
    }

    // The active Kepler is there again: its page takes over, but never under a chat that is open or speaks.
    private fun handBack(): Boolean {
        if (!standsIn || main.chrome.detail || front !== main || SessionVoice.mode != SessionVoice.Mode.Off) return false
        if (guests.none { it.kepler?.id == active?.id && it.state == "on" }) return false
        onMainBack()
        return true
    }

    /** The main page's list gets what the guests have now. */
    internal fun tell() {
        if (handBack()) return
        val s = self ?: return
        val w = main.web ?: return
        if (!main.loaded) return
        val json = buildJsonObject {
            put("main", active?.id)
            putJsonObject("self") { put("id", s.id); put("name", nameOf(s)) }
            putJsonArray("others") {
                for (g in guests) g.kepler?.let { k -> addJsonObject { put("id", k.id); put("name", nameOf(k)); put("state", g.state); put("error", g.error); put("data", g.overview ?: JsonNull) } }
            }
        }.toString()
        if (json == told) return
        told = json
        w.view.evaluateJavascript("window.keplerOrbit && keplerOrbit.guests && keplerOrbit.guests(JSON.parse(${JsonPrimitive(json)}))", null)
    }
}

/**
 * What the app's tab does to the pages: [follow], nothing — the one in front went there by itself, into a detail (a session
 * opened from the backlog) —; [leave], the one in front goes back to its list, so it says no other tab later; [go], the
 * tab's page is told it.
 */
internal data class TabMove(val follow: Boolean, val leave: Boolean, val go: Boolean)

/** [same]: the tab's page is in front already, which is at [frontAt], in a [detail] or not; the tab's page is at [pageAt]. */
internal fun moveTo(dest: String, again: Boolean, same: Boolean, frontAt: String?, detail: Boolean, pageAt: String?): TabMove =
    if (!again && detail && frontAt == dest && (same || dest == Tab.Sessions.dest)) TabMove(follow = true, leave = false, go = false)
    else TabMove(follow = false, leave = !same, go = again || !same || dest != pageAt)

/** What each Kepler had last, by its address: the bar stands from the start, and one asleep keeps its tabs. */
private class Offers(ctx: Context) {
    private val kept = ctx.applicationContext.getSharedPreferences("orbit_offers", Context.MODE_PRIVATE)
    fun of(server: ServerConfig) = kept.getStringSet(server.url, emptySet()).orEmpty().let { OrbitChrome(teams = "teams" in it, backlog = "backlog" in it) }
    fun keep(server: ServerConfig, c: OrbitChrome) {
        val has = listOf("teams", "backlog").filter { c.offers(it) }.toSet()
        if (kept.getStringSet(server.url, null) != has) kept.edit().putStringSet(server.url, has).apply()
    }
}

/** What a message's tap opens: a plugin's [station] in the page of the Kepler [server]. */
data class Place(val server: String, val station: String)

private const val OLD_MS = 12_000L
private const val YOUNG_MS = 50_000L // the server's ask for the Teams chats may take 45 s
private const val PLACE_MS = 30_000L
private const val ASK_MS = 6_000L

/**
 * One orbit page: its WebView, whether it loaded, why not, what it said of itself. [kepler]: whose it is, for a guest's
 * page beside the main one ([Orbits]). Main thread only.
 */
class Orbit internal constructor(internal val ctx: Context, private val server: ServerConfig, private val now: State<OrbitNow>, internal val orbits: Orbits, internal var kepler: SavedServer?) {
    var web by mutableStateOf<OrbitWeb?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var loaded by mutableStateOf(false)
        private set
    private val offers = Offers(ctx)
    private val handler = Handler(Looper.getMainLooper())
    var chrome by mutableStateOf(offers.of(server))
        private set
    // Where the page said it is (chrome): a place it went to by itself is not sent back to it.
    internal var fromPage: String? = null
    // The app in front (ON_START to ON_STOP).
    private var started = false
    // This load failed; or it worked. An error stays until one did.
    private var broken = false
    private var arrived = false
    private var loadedAt = 0L

    /** A guest's word on its Kepler (media/keplers.js tell). */
    internal var overview: JsonElement? = null
        private set
    /** Where a guest is: "off" (not reachable), "on", "loading", or "old" — its Kepler knows no shared list. */
    internal val state get() = when {
        error != null -> "off"
        overview != null -> "on"
        loaded && SystemClock.elapsedRealtime() - loadedAt > OLD_MS -> "old"
        else -> "loading"
    }

    /** The page's first address: the token exchanged for the session cookie (the server redirects to the page). */
    internal val entryUrl: String = Uri.parse("${server.url}/orbit").buildUpon()
        .appendQueryParameter("transport", "app")
        .appendQueryParameter("token", server.token)
        .build().toString()
    private val origin = originOf(Uri.parse(server.url))

    internal val dest get() = if (if (kepler == null) orbits.placed == null else orbits.placed === this) now.value.dest else "sessions"
    internal fun go(dest: String) { web?.view?.evaluateJavascript("window.keplerTouch && keplerTouch.go('$dest')", null) }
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
        if (kepler == null) error = null
        val w = web
        if (w == null) { web = OrbitWeb(ctx, this); pace(); return }
        loading()
        w.view.loadUrl(entryUrl)
    }

    /**
     * A load begins. A computer that sleeps answers nothing at all, and the WebView waits minutes for it: a short ask of
     * its Kepler says so at once.
     */
    internal fun loading() {
        broken = false
        arrived = false
        loadedAt = 0L
        handler.removeCallbacks(again)
        asking?.cancel()
        asking = CoroutineScope(Dispatchers.Main).launch {
            try { withTimeout(ASK_MS) { Server.ping(server) } } catch (e: IOException) { silent(e.message) } catch (e: TimeoutCancellationException) { silent(null) }
        }
    }
    private var asking: Job? = null

    private fun silent(why: String?) { if (!arrived && !broken) failed(ctx.getString(R.string.orbit_unreachable, why ?: ctx.getString(R.string.orbit_no_answer))) }

    private fun failed(why: String) {
        error = why
        if (kepler == null) { if (!loaded) orbits.onLost(); return }
        overview = null
        orbits.front(this, false)
        orbits.tell()
    }

    internal fun loaded(w: OrbitWeb) {
        if (w !== web) return
        if (broken) return
        error = null
        arrived = true
        loaded = true
        loadedAt = SystemClock.elapsedRealtime()
        fromPage = null
        go(dest)
        w.view.evaluateJavascript("window.keplerOrbit && keplerOrbit.visible(${w.live == true})", null)
        orbits.loaded(this)
    }

    internal fun broke(w: OrbitWeb, why: String) {
        if (w !== web) return
        Log.w(TAG, "the orbit page did not load: $why")
        broken = true
        failed(why)
    }

    internal fun overview(w: OrbitWeb, json: String) {
        if (w !== web || kepler == null) return
        overview = runCatching { Json.parseToJsonElement(json) }.getOrNull() ?: return
        orbits.tell()
    }

    // What the page says of itself: its place, a detail or not, the bar's counts.
    internal fun chrome(w: OrbitWeb, json: String) {
        if (w !== web) return
        says(runCatching { chromeOf(json) }.getOrNull() ?: return)
    }

    // What it said last, looked at again once it is no longer young: a Teams that is gone goes then.
    private val again = Runnable { heard?.let { if (web != null) says(it) } }
    private var heard: OrbitChrome? = null

    private fun says(said: OrbitChrome) {
        heard = said
        // A page just loaded has not read its Teams and backlog yet: what it had last stands till then.
        val had = offers.of(server)
        val young = loadedAt == 0L || SystemClock.elapsedRealtime() - loadedAt < YOUNG_MS
        val c = if (young) said.copy(teams = said.teams || had.teams, backlog = said.backlog || had.backlog) else said
        handler.removeCallbacks(again)
        if (c.teams != said.teams || c.backlog != said.backlog) handler.postDelayed(again, YOUNG_MS + 2_000)
        chrome = c
        fromPage = c.dest
        if (!c.locked) offers.keep(server, c)
        if (kepler != null) { orbits.place(this); orbits.front(this, c.front) }
        orbits.said(this)
    }

    // A WebView whose renderer went can do nothing more: out of its layout and destroyed at once, a new one in its place.
    internal fun renderGone(w: OrbitWeb, crashed: Boolean) {
        Log.w(TAG, "the orbit's renderer ${if (crashed) "crashed" else "was killed"}: a new page")
        w.dictation.cancel()
        w.gone = true
        w.destroy()
        if (w !== web) return
        loaded = false
        overview = null
        if (kepler != null) orbits.front(this, false)
        web = if (started) OrbitWeb(ctx, this) else null
        pace()
    }

    /** The page gone (the activity's end, a new server): its WebView destroyed. */
    internal fun close() {
        asking?.cancel()
        handler.removeCallbacks(again)
        web?.let { w -> w.dictation.cancel(); w.gone = true; if (!w.view.isAttachedToWindow) w.destroy() }
        web = null
    }

    private companion object {
        const val TAG = "KeplerOrbit"
    }
}

/**
 * What the orbit's page says of itself (media/orbit.js reportChrome): the place it shows (sessions, teams, backlog —
 * the app's tab follows it), whether a detail shows (a chat, a story: the phone's bar goes, Back goes
 * to the page), whether a guest's page is to come to the front ([Orbits]), the bar's counts, whether Kepler's setup is not finished yet (locked: the page waits, no tabs), and
 * what this server has: Teams chats, a backlog (their tabs only then).
 */
data class OrbitChrome(val dest: String = "sessions", val detail: Boolean = false, val front: Boolean = false, val locked: Boolean = false, val teams: Boolean = false, val backlog: Boolean = false, val badges: Map<String, Int> = emptyMap()) {
    /** Whether this Kepler has what the tab [dest] shows: Teams chats, a backlog; the rest always. */
    fun offers(dest: String) = when (dest) { "teams" -> teams; "backlog" -> backlog; else -> true }
}

private fun chromeOf(json: String): OrbitChrome {
    val o = Json.parseToJsonElement(json).jsonObject
    return OrbitChrome(
        dest = o["dest"]?.jsonPrimitive?.content ?: "sessions",
        detail = o["detail"]?.jsonPrimitive?.booleanOrNull ?: false,
        front = o["front"]?.jsonPrimitive?.booleanOrNull ?: false,
        locked = o["locked"]?.jsonPrimitive?.booleanOrNull ?: false,
        teams = o["teams"]?.jsonPrimitive?.booleanOrNull ?: false,
        backlog = o["backlog"]?.jsonPrimitive?.booleanOrNull ?: false,
        badges = o["badges"]?.jsonObject?.mapValues { it.value.jsonPrimitive.intOrNull ?: 0 } ?: emptyMap(),
    )
}

/**
 * A WebView whose page counts as seen while [awake], the screen off, another page in [front] of it or not: of an unseen
 * page Android stops the timers, and with them its way back to the server after a break in the network (SessionVoice).
 */
class AwakeWebView(ctx: Context) : WebView(ctx) {
    var awake = false
        set(on) {
            if (field == on) return
            field = on
            super.onWindowVisibilityChanged(if (on) VISIBLE else windowVisibility)
            place()
        }
    var front = false
        set(on) { field = on; place() }

    // Awake behind another page: there, but not to be seen.
    private fun place() {
        visibility = if (front || awake) VISIBLE else INVISIBLE
        alpha = if (front) 1f else 0f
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
    private fun heard(by: String) = { pcm: ByteArray?, error: String? -> script("window.keplerOrbit && keplerOrbit.$by && keplerOrbit.$by(${pcm?.let { "'${Base64.encodeToString(it, Base64.NO_WRAP)}'" }}, ${JsonPrimitive(error)})") }
    internal val mic = PageMicrophone(ctx, 16_000, MediaRecorder.AudioSource.VOICE_RECOGNITION, heard("micAudio"))
    private val recorder = PageMicrophone(ctx, 48_000, MediaRecorder.AudioSource.MIC, heard("recorded"))
    /** Its session's voice among the app's. */
    internal val seat = SessionVoice.Seat(script)
    // Seen or not, as the page was told last (null: not yet).
    var live: Boolean? = null
        private set
    // Let go by the orbit: destroyed once out of the layout.
    internal var gone = false
    private var destroyed = false
    // A video of the page over the whole screen; Back or its own button ends it.
    private var video: Dialog? = null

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
            settings.mediaPlaybackRequiresUserGesture = false // a sound asked for by a tap may take the server a while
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
                override fun onShowCustomView(shown: View, callback: CustomViewCallback) {
                    video = Dialog(ctx, android.R.style.Theme_Black_NoTitleBar_Fullscreen).apply {
                        setContentView(shown)
                        setOnDismissListener { video = null; callback.onCustomViewHidden() }
                        show()
                        WindowCompat.getInsetsController(window!!, shown).apply {
                            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                            hide(WindowInsetsCompat.Type.systemBars())
                        }
                    }
                }
                override fun onHideCustomView() { video?.dismiss() }
                override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                    // Several kinds (sound and video): the WebView's own intent takes the first alone.
                    val kinds = params.acceptTypes.filter { '/' in it }.toTypedArray()
                    val intent = params.createIntent().putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                    orbit.choose(callback, if (kinds.size > 1) intent.setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES, kinds) else intent)
                    return true
                }
                override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                    if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) Log.w("KeplerOrbit", "page: ${m.message()} (${m.sourceId()}:${m.lineNumber()})")
                    return true
                }
            }
            addJavascriptInterface(OrbitBridge(ctx, dictation, orbit, this@OrbitWeb), "KeplerHost")
            orbit.loading()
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
        else { dictation.cancel(); mic.close(); if (recorder.on) { record(false); heard("recorded")(null, "away") }; view.evaluateJavascript("window.keplerOrbit && keplerOrbit.visible(false)", null); if (seat.mode == SessionVoice.Mode.Off) view.onPause() }
    }

    /** A recording by the page: the microphone in full quality, the screen on meanwhile. */
    internal fun record(on: Boolean) {
        val may = ContextCompat.checkSelfPermission(view.context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (on && may) recorder.open() else recorder.close()
        view.keepScreenOn = on && may
        if (on && !may) heard("recorded")(null, "no-mic")
    }

    /** The page's word on a session's voice; switched off while nobody sees the page, it rests now. */
    internal fun voice(ctx: Context, mode: String, title: String) {
        SessionVoice.set(ctx, seat, mode, title)
        view.awake = seat.mode != SessionVoice.Mode.Off
        if (seat.mode == SessionVoice.Mode.Off && live == false) view.onPause()
    }

    internal fun destroy() {
        if (destroyed) return
        destroyed = true
        video?.dismiss()
        mic.close()
        recorder.close()
        SessionVoice.set(view.context.applicationContext, seat, "", "")
        SessionSound.drop(seat)
        (view.parent as? ViewGroup)?.removeView(view)
        view.destroy()
    }
}

/** What the page (media/host-client.js, transport "app") asks of the app. Called on the WebView's binder thread. */
private class OrbitBridge(private val ctx: Context, private val dictation: Dictation, private val orbit: Orbit, private val web: OrbitWeb) {
    private val main = Handler(Looper.getMainLooper())
    private val name = orbit.kepler?.let(orbit.orbits::nameOf).orEmpty()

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
    @JavascriptInterface fun sound(action: String, data: String) = main.post { SessionSound.order(ctx.applicationContext, web.seat, action, data) }

    /** The sentence after the one that plays (base64): it follows without a gap, voiceEnded() comes between the two. */
    @JavascriptInterface fun soundNext(data: String) = main.post { SessionSound.order(ctx.applicationContext, web.seat, "next", data) }

    /** This page's session has more to say after the sentence that plays, or no more. */
    @JavascriptInterface fun more(on: Boolean) = main.post { SessionSound.more(web.seat, on) }

    /** The owner speaks to this page's session, or has finished: the other sessions' voices wait. */
    @JavascriptInterface fun hush(on: Boolean) = main.post { SessionSound.hush(web.seat, on) }

    // ── several Keplers (Orbits, media/keplers.js) ──

    /** This page's Kepler when it is a guest beside the main one, "" on the main page. */
    @JavascriptInterface fun guest(): String = name

    /** A guest's word on its Kepler: its sessions, its quotas, what is wrong there. */
    @JavascriptInterface fun overview(json: String) = main.post { orbit.overview(web, json) }

    /** The main page: what the owner tapped on another Kepler's session. */
    @JavascriptInterface fun toGuest(id: String, act: String) = main.post { if (orbit.kepler == null) orbit.orbits.act(id, act) }

    @JavascriptInterface fun renameKepler(id: String, name: String) = main.post { if (orbit.kepler == null && name.isNotBlank()) orbit.orbits.rename(id, name) }

    /** The microphone for Kepler's own dictation: its sound to keplerOrbit.micAudio(). */
    @JavascriptInterface fun mic(on: Boolean) = main.post { if (on) web.mic.open() else web.mic.close() }

    /** Something plays in the page that is to be watched (a walk through a change): the screen stays on meanwhile. */
    @JavascriptInterface fun screenOn(on: Boolean) = main.post { web.view.keepScreenOn = on }

    /** The microphone in full quality for a recording: its sound to keplerOrbit.recorded(). */
    @JavascriptInterface fun record(on: Boolean) = main.post { web.record(on) }

    /** The phone's page for this app: its permissions. */
    @JavascriptInterface fun phoneSettings() = main.post {
        ctx.startActivity(Intent(ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", ctx.packageName, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    @JavascriptInterface fun dictate(action: String) = main.post {
        when (action) {
            "start" -> dictation.start()
            "stop" -> dictation.stop()
            else -> dictation.cancel()
        }
    }
}
