package dev.kepler.android

import android.Manifest
import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.automirrored.filled.VolumeOff
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.outlined.Adjust
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.DoNotDisturbOn
import androidx.compose.material.icons.outlined.Event
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.material.icons.outlined.Hearing
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.MailOutline
import androidx.compose.material.icons.outlined.MonitorHeart
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.automirrored.outlined.VolumeOff
import androidx.compose.material.icons.automirrored.outlined.VolumeUp
import androidx.compose.material.icons.outlined.ViewKanban
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.util.Locale
import kotlin.math.roundToInt

/** The app's places: talking to the assistant, and the orbit's — the server's sessions, its on-call (where the server
 *  runs one), Teams, the backlog, one page (OrbitScreen) that the bar leads. The knowledge training is in
 *  the settings. */
enum class Tab(@StringRes val label: Int) {
    Assistant(R.string.app_name), Sessions(R.string.tab_sessions), Oncall(R.string.tab_oncall), Teams(R.string.tab_teams),
    Backlog(R.string.tab_backlog);

    /** The orbit page's place for this tab (media/orbit.js keplerTouch.go). */
    val dest: String get() = name.lowercase()
}

/** Whether the server has what the tab shows (the page's chrome): on-call, Teams chats, a backlog; the rest always. */
fun Tab.offeredBy(c: OrbitChrome): Boolean = when (this) {
    Tab.Oncall -> c.oncall
    Tab.Teams -> c.teams
    Tab.Backlog -> c.backlog
    else -> true
}

class MainActivity : ComponentActivity() {

    companion object {
        const val EXTRA_LISTEN = "dev.kepler.android.LISTEN"
        const val EXTRA_CANCEL_NOTIFICATION = "dev.kepler.android.CANCEL_NOTIFICATION"
        const val EXTRA_DECK = "dev.kepler.android.DECK"
        const val EXTRA_SERVER = "dev.kepler.android.SERVER"
        const val EXTRA_PLACE = "dev.kepler.android.PLACE"
        const val EXTRA_PLACE_SERVER = "dev.kepler.android.PLACE_SERVER"

        /** Opens the app; [server]: the Kepler a notification came from, which becomes the active one. */
        fun openIntent(ctx: Context, server: String? = null): Intent = Intent(ctx, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .apply { if (server != null) putExtra(EXTRA_SERVER, server) }

        /** Opens the app straight into listening mode (tile, widget, a notification's "Reply"). */
        fun listenIntent(ctx: Context, cancelNotificationId: Int = -1, server: String? = null): Intent = openIntent(ctx, server)
            .putExtra(EXTRA_LISTEN, true)
            .apply { if (cancelNotificationId >= 0) putExtra(EXTRA_CANCEL_NOTIFICATION, cancelNotificationId) }

        /** Opens the sessions (question notifications). */
        fun deckIntent(ctx: Context, server: String? = null): Intent = openIntent(ctx, server).putExtra(EXTRA_DECK, true)

        /** Opens a station of a Kepler's page; the active Kepler stays (its page lies behind, Orbits). */
        fun placeIntent(ctx: Context, place: Place): Intent = openIntent(ctx).putExtra(EXTRA_PLACE_SERVER, place.server).putExtra(EXTRA_PLACE, place.station)
    }

    private lateinit var micPermLauncher: androidx.activity.result.ActivityResultLauncher<String>
    private lateinit var notifPermLauncher: androidx.activity.result.ActivityResultLauncher<String>
    private var hasMicPerm by mutableStateOf(false)
    private var hasNotifPerm by mutableStateOf(false)
    private var ambient by mutableStateOf(false)
    // The tab shown, the last one again after the process was gone (Settings.lastTab).
    private var tab by mutableStateOf(Tab.Assistant)
    // A pairing link opened from outside (kepler://pair): the setup shows prefilled, nothing is saved unasked.
    private var pairLink by mutableStateOf<ServerConfig?>(null)
    private var place by mutableStateOf<Place?>(null)
    // On-call, Teams or the backlog was the last: the app opens on Sessions and goes on there once the page says the server
    // has it (its chrome, restoreDue) — not after the user went their own way first (a tab, a chat opened, an intent).
    private var dueTab: Tab? = null
    private var charging = false
    private var pendingListen = false
    // Opened to talk (tile, widget, "Reply"): the charger must not pull it into the desk display.
    private var listenLaunch = false

    // Charging = desk display. Entering the charger (or coming back to the app
    // while charging) switches to ambient; unplugging leaves it.
    private val powerReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (intent.action) {
                Intent.ACTION_POWER_CONNECTED -> setCharging(true)
                Intent.ACTION_POWER_DISCONNECTED -> setCharging(false)
                Intent.ACTION_BATTERY_CHANGED -> {
                    val plugged = intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0)
                    val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
                    setCharging(
                        plugged != 0 || status == BatteryManager.BATTERY_STATUS_CHARGING ||
                            status == BatteryManager.BATTERY_STATUS_FULL,
                    )
                }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)
        hasMicPerm = ContextCompat.checkSelfPermission(
            this, Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        hasNotifPerm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                this, Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else true

        micPermLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
            hasMicPerm = it
            if (it) startPendingListen() else pendingListen = false
        }
        notifPermLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
            hasNotifPerm = it
        }

        val last = runBlocking { Settings.lastTab(this@MainActivity).first() }?.let { n -> Tab.entries.firstOrNull { it.name == n } } ?: Tab.Assistant
        dueTab = last.takeIf { it == Tab.Oncall || it == Tab.Teams || it == Tab.Backlog }
        tab = if (dueTab != null) Tab.Sessions else last
        lifecycleScope.launch { snapshotFlow { tab }.drop(1).collect { Settings.setLastTab(this@MainActivity, it.name) } }
        // While the app is in front: the deck every 15 s, proactive messages and the status every 30 s — and once at
        // each return to the front.
        lifecycleScope.launch { repeatOnLifecycle(Lifecycle.State.STARTED) { Feeds.foreground(this@MainActivity) } }
        // Each Kepler's label is its assistant's name: asked once of those that have none yet.
        lifecycleScope.launch { Keplers.nameMissing(this@MainActivity) }
        if (savedInstanceState == null) handleIntent(intent)
        // Questions and calls arrive as notifications.
        if (savedInstanceState == null && !hasNotifPerm && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
        val initialServer = runBlocking { Settings.server(this@MainActivity).first() }

        setContent {
            KeplerTheme {
                val server by remember { Settings.server(this@MainActivity) }.collectAsState(initial = initialServer)
                val cfg = server
                if (cfg == null) {
                    SetupScreen(prefill = pairLink, onSaved = ::saveServer)
                } else {
                    AppScreen(
                        server = cfg,
                        pairLink = pairLink,
                        onSaveServer = ::saveServer,
                        onPairLinkDone = { pairLink = null },
                        hasMicPerm = hasMicPerm,
                        hasNotifPerm = hasNotifPerm,
                        requestMic = { micPermLauncher.launch(Manifest.permission.RECORD_AUDIO) },
                        requestNotif = {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                            }
                        },
                        ambient = ambient,
                        setAmbient = { ambient = it },
                        tab = tab,
                        setTab = { dueTab = null; tab = it },
                        place = place,
                        onPlaceDone = { place = null },
                        restoreDue = ::restoreDue,
                    )
                }
            }
        }
    }

    // A server saved (setup, a pairing link, settings): kept by its address and made the active Kepler.
    private fun saveServer(cfg: ServerConfig) {
        pairLink = null
        lifecycleScope.launch { Keplers.save(this@MainActivity, cfg) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        intent ?: return
        val notifId = intent.getIntExtra(EXTRA_CANCEL_NOTIFICATION, -1)
        if (notifId >= 0) Notifications.cancel(this, notifId)
        // A notification of another Kepler: the app goes over to it.
        intent.getStringExtra(EXTRA_SERVER)?.let { id ->
            intent.removeExtra(EXTRA_SERVER)
            lifecycleScope.launch { Keplers.activate(this@MainActivity, id) }
        }
        intent.data?.takeIf { it.scheme == "kepler" }?.let { data ->
            intent.data = null
            pairLink = ServerLink.parsePairLink(data.toString())
            ambient = false
        }
        if (intent.getBooleanExtra(EXTRA_DECK, false)) {
            intent.removeExtra(EXTRA_DECK)
            ambient = false
            dueTab = null
            tab = Tab.Sessions
        }
        intent.getStringExtra(EXTRA_PLACE)?.let { station ->
            intent.removeExtra(EXTRA_PLACE)
            place = Place(intent.getStringExtra(EXTRA_PLACE_SERVER)!!, station)
            ambient = false
            dueTab = null
            tab = Tab.Sessions
        }
        // "Share" from another app: the pictures, files or text go into the composer, the voice tab shows them.
        if (intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE) {
            val uris = if (intent.action == Intent.ACTION_SEND) {
                listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
            } else {
                IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
            }
            intent.getStringExtra(Intent.EXTRA_TEXT)?.takeIf { it.isNotBlank() }?.let { text ->
                Composer.draft.value = listOf(Composer.draft.value, text).filter { it.isNotBlank() }.joinToString("\n")
            }
            intent.action = null
            ambient = false
            listenLaunch = true
            dueTab = null
            tab = Tab.Assistant
            if (uris.isNotEmpty()) lifecycleScope.launch {
                try { Composer.add(this@MainActivity, uris) } catch (e: Exception) { KeplerSession.showError(e.message ?: e.javaClass.simpleName) }
            }
        }
        if (intent.getBooleanExtra(EXTRA_LISTEN, false)) {
            intent.removeExtra(EXTRA_LISTEN)
            pendingListen = true
            listenLaunch = true
            tab = Tab.Assistant
        }
    }

    override fun onStart() {
        super.onStart()
        KeplerSession.setVisible(true)
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_POWER_CONNECTED)
            addAction(Intent.ACTION_POWER_DISCONNECTED)
            addAction(Intent.ACTION_BATTERY_CHANGED)
        }
        // BATTERY_CHANGED is sticky: registering delivers the current state right away.
        ContextCompat.registerReceiver(this, powerReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    override fun onResume() {
        super.onResume()
        startPendingListen()
    }

    override fun onStop() {
        unregisterReceiver(powerReceiver)
        charging = false
        listenLaunch = false
        dueTab = null
        KeplerSession.setVisible(false)
        super.onStop()
    }

    // What the page says of itself, while a tab is due: that tab once the server has it, the user still on Sessions.
    private fun restoreDue(c: OrbitChrome) {
        val due = dueTab ?: return
        if (tab != Tab.Sessions || c.detail) dueTab = null
        else if (due.offeredBy(c)) { dueTab = null; tab = due }
    }

    private fun setCharging(now: Boolean) {
        if (now == charging) return
        charging = now
        ambient = now && !listenLaunch
    }

    private fun startPendingListen() {
        if (!pendingListen) return
        if (!hasMicPerm) {
            micPermLauncher.launch(Manifest.permission.RECORD_AUDIO)
            return
        }
        pendingListen = false
        ambient = false
        KeplerSession.startListening(this)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AppScreen(
    server: ServerConfig,
    pairLink: ServerConfig?,
    onSaveServer: (ServerConfig) -> Unit,
    onPairLinkDone: () -> Unit,
    hasMicPerm: Boolean,
    hasNotifPerm: Boolean,
    requestMic: () -> Unit,
    requestNotif: () -> Unit,
    ambient: Boolean,
    setAmbient: (Boolean) -> Unit,
    tab: Tab,
    setTab: (Tab) -> Unit,
    place: Place?,
    onPlaceDone: () -> Unit,
    restoreDue: (OrbitChrome) -> Unit,
) {
    val ctx = LocalContext.current
    val wakeState by WakeWordService.state.collectAsState()
    val wakeActive = wakeState !is WakeState.Stopped
    val wakeReady by WakeModels.ready.collectAsState()
    val phase by KeplerSession.phase.collectAsState()
    val subtitles by KeplerSession.subtitles.collectAsState()
    val transcript by KeplerSession.transcript.collectAsState()
    val error by KeplerSession.error.collectAsState()
    val online by KeplerSession.online.collectAsState()
    val debugMode by KeplerSession.debugMode.collectAsState()
    val phoneDnd by PhoneDnd.on.collectAsState()
    val direct by KeplerSession.direct.collectAsState()
    val quiet by KeplerSession.quiet.collectAsState()
    val realStatus by StatusStore.status.collectAsState()
    val debugStatus by StatusStore.debugStatus.collectAsState()
    val status = debugStatus ?: realStatus
    val keplers by remember { Settings.servers(ctx) }.collectAsState(initial = emptyList())
    val activeKepler by remember { Settings.activeServer(ctx) }.collectAsState(initial = null)
    val keplerScope = rememberCoroutineScope()

    // Wall clock: every second on the desk display, on each full minute otherwise —
    // the meeting countdown / "Now · until" line and its expiry follow this tick.
    val now by produceState(System.currentTimeMillis(), ambient) {
        while (isActive) {
            value = System.currentTimeMillis()
            delay(if (ambient) 1000 - value % 1000 else 60_000 - value % 60_000)
        }
    }

    var showSettings by remember { mutableStateOf(false) }
    var showTraining by remember { mutableStateOf(false) }
    var avatarBox by remember { mutableStateOf<Rect?>(null) }
    // A tab tapped again.
    var reselect by remember { mutableIntStateOf(0) }
    val select: (Tab) -> Unit = { t -> if (t == tab) reselect++ else setTab(t) }
    // A pairing link opened from outside: the settings, prefilled.
    LaunchedEffect(pairLink) { if (pairLink != null) showSettings = true }
    // The orbit's page, kept over the layouts below (OrbitScreen rememberOrbits): what it says of itself (where it is,
    // a detail or not, the bar's counts — OrbitChrome).
    val orbits = rememberOrbits(
        server, activeKepler, keplers, tab.dest, reselect, shown = !ambient && tab != Tab.Assistant,
        onChrome = { c ->
            // Kepler not set up yet: the page's lock screen, not the voice tab (it could not answer). A tab the server no
            // longer offers (Teams without chats, no backlog): the sessions.
            if ((c.locked && tab == Tab.Assistant) || !tab.offeredBy(c)) setTab(Tab.Sessions)
            restoreDue(c)
            // A place the page went to by itself (a session opened): its tab follows.
            if (tab != Tab.Assistant) Tab.entries.firstOrNull { it != Tab.Assistant && it.dest == c.dest }?.let { if (it != tab) setTab(it) }
        },
        onSettings = { showSettings = true },
    )
    val chrome = orbits.chrome
    LaunchedEffect(place, orbits) { place?.let { orbits.open(it); onPlaceDone() } }

    val serverDnd = status?.let { it.dnd && StatusStore.isFresh(it, now) } ?: false
    val dnd = phoneDnd || serverDnd
    val mode = debugMode ?: when (phase) {
        Phase.Listening -> "listening"
        Phase.Thinking -> "thinking"
        Phase.Speaking -> "speaking"
        Phase.Idle -> when {
            !online -> "offline"
            dnd -> "dnd"
            else -> "idle"
        }
    }
    val conversing = phase != Phase.Idle || debugMode in setOf("listening", "thinking", "speaking")
    val avatarState = AvatarState(
        mode = mode,
        text = subtitles.lastOrNull()?.text ?: "",
        dnd = dnd,
        dim = if (ambient && !conversing) 0.45f else 1f,
    )
    val talk = { if (!hasMicPerm) requestMic() else KeplerSession.talk(ctx) }
    val toggleWake = {
        when {
            wakeActive -> WakeWordService.stop(ctx)
            !hasMicPerm -> requestMic()
            !hasNotifPerm -> requestNotif()
            else -> WakeWordService.start(ctx)
        }
    }

    // Desk display: keep the screen on and hide the system bars.
    val view = LocalView.current
    DisposableEffect(ambient) {
        view.keepScreenOn = ambient
        val window = (view.context as Activity).window
        val controller = WindowCompat.getInsetsController(window, view)
        if (ambient) {
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars())
        }
        onDispose { view.keepScreenOn = false }
    }

    BoxWithConstraints(Modifier.fillMaxSize().background(JColors.Bg)) {
        val landscape = maxWidth > maxHeight
        val density = LocalDensity.current
        // One WebView for every layout — only its bounds change: the desk display's, the voice tab's box, else out of sight.
        val box = avatarBox
        val avatarShown = ambient || (tab == Tab.Assistant && box != null)
        val avatarBounds = when {
            ambient && landscape -> Modifier.fillMaxHeight().fillMaxWidth(0.55f).align(Alignment.CenterEnd)
            ambient -> Modifier.fillMaxWidth().fillMaxHeight(0.64f).align(Alignment.BottomCenter)
            tab == Tab.Assistant && box != null -> with(density) {
                Modifier.offset { IntOffset(box.left.roundToInt(), box.top.roundToInt()) }.size(box.width.toDp(), box.height.toDp())
            }
            else -> Modifier.size(1.dp).alpha(0f)
        }
        AvatarView(avatarState, avatarShown, avatarBounds)

        if (ambient) {
            // Touch layer over the figure: tap stops an answer started from the app.
            Box(
                Modifier.fillMaxSize().pointerInput(phase) {
                    detectTapGestures { if (phase == Phase.Speaking || phase == Phase.Thinking) KeplerSession.interrupt() }
                },
            )
            AmbientOverlay(
                now = now,
                status = status,
                phoneDnd = phoneDnd,
                serverDnd = serverDnd,
                subtitles = subtitles,
                conversing = conversing,
                landscape = landscape,
                onExit = { setAmbient(false) },
            )
        } else {
            // A tablet: the tabs as a rail on the left — from the width of a tablet on (Material's expanded window class).
            val wide = maxWidth >= WIDE
            // The orbit's tabs have the page's own header (its gear); the voice tab this one.
            val nativeTop = tab == Tab.Assistant
            val topBar = @Composable {
                TopBar(
                    figure = { FigureBox(phase, onAvatarBox = { avatarBox = it }) },
                    state = stateLine(phase, online, wakeState, wakeActive),
                    title = activeKepler?.label ?: stringResource(R.string.app_name),
                    keplers = keplers,
                    activeId = activeKepler?.id,
                    onChoose = { id -> keplerScope.launch { Keplers.activate(ctx, id) } },
                ) {
                    // Straight to the server's assistant session, or its quick front desk first.
                    val directLabel = stringResource(if (direct) R.string.direct_on else R.string.direct_off)
                    IconAction(
                        Icons.Outlined.Psychology, directLabel,
                        onClick = {
                            KeplerSession.setDirect(!direct)
                            Toast.makeText(ctx, if (direct) R.string.direct_off else R.string.direct_on, Toast.LENGTH_SHORT).show()
                        },
                        tint = if (direct) JColors.Ice else JColors.Mute,
                    )
                    // Quiet: answers as text only, nothing spoken.
                    IconAction(
                        if (quiet) Icons.AutoMirrored.Outlined.VolumeOff else Icons.AutoMirrored.Outlined.VolumeUp,
                        stringResource(if (quiet) R.string.quiet_on else R.string.quiet_off),
                        onClick = {
                            KeplerSession.setQuiet(!quiet)
                            Toast.makeText(ctx, if (quiet) R.string.quiet_off else R.string.quiet_on, Toast.LENGTH_SHORT).show()
                        },
                        tint = if (quiet) JColors.Amber else JColors.Said,
                    )
                    // The wake word only with imported models (Settings → Wake word); a running one can always be stopped.
                    if (wakeReady || wakeActive) IconAction(
                        Icons.Outlined.Hearing,
                        stringResource(if (wakeActive) R.string.wake_stop else R.string.wake_start),
                        onClick = toggleWake, tint = if (wakeActive) JColors.Ice else JColors.Said,
                    )
                    IconAction(
                        Icons.Outlined.DoNotDisturbOn,
                        stringResource(if (phoneDnd) R.string.dnd_on else R.string.do_not_disturb),
                        onClick = { PhoneDnd.set(ctx, !phoneDnd) }, tint = if (phoneDnd) JColors.Amber else JColors.Said,
                    )
                    IconAction(Icons.Outlined.Settings, stringResource(R.string.settings), onClick = { showSettings = true })
                }
            }
            val content = @Composable {
                Box(Modifier.fillMaxSize()) {
                    // One page for the orbit's tabs, kept while the voice tab shows (paused and hidden then).
                    OrbitTab(orbits, shown = tab != Tab.Assistant)
                    if (tab == Tab.Assistant) AssistantTab(
                            status = status, now = now, phoneDnd = phoneDnd, serverDnd = serverDnd,
                            phase = phase, transcript = transcript, error = error,
                            onTalk = talk,
                        )
                }
            }
            // A detail of the orbit's (a chat, on-call, a story) takes the phone's whole screen: no bar under it.
            // Nor while Kepler's setup is not finished: the page waits, and the tabs would lead nowhere.
            val bar = !chrome.locked && !(tab != Tab.Assistant && chrome.detail)
            // On-call, Teams and the backlog only where the server has them (the page says so).
            val tabs = Tab.entries.filter { it.offeredBy(chrome) }
            if (wide) {
                Row(Modifier.fillMaxSize().systemBarsPadding().imePadding()) {
                    if (!chrome.locked) NavRail(tabs, tab, chrome.badges, onSelect = select)
                    Column(Modifier.weight(1f).fillMaxHeight()) {
                        if (nativeTop) topBar()
                        Box(Modifier.weight(1f).fillMaxWidth()) { content() }
                    }
                }
            } else {
                Column(Modifier.fillMaxSize().systemBarsPadding().imePadding()) {
                    if (nativeTop) topBar()
                    Box(Modifier.weight(1f).fillMaxWidth()) { content() }
                    // The keyboard needs the room (the voice tab's text field, a sheet's field).
                    if (bar && !WindowInsets.isImeVisible) NavBar(tabs, tab, chrome.badges, onSelect = select)
                }
            }
        }
    }

    if (showSettings) SettingsSheet(
        server = server,
        pairLink = pairLink,
        onSaveServer = { onSaveServer(it); showSettings = false },
        onDesk = { setAmbient(true) },
        onTraining = { showTraining = true },
        onDismiss = { showSettings = false; onPairLinkDone() },
    )
    // The knowledge training (the questions to swipe), from the settings, over the whole app.
    if (showTraining) {
        BackHandler { showTraining = false }
        Column(Modifier.fillMaxSize().background(JColors.Bg).systemBarsPadding()) {
            Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 16.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                IconAction(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.back), onClick = { showTraining = false })
                Text(stringResource(R.string.training), color = JColors.Ink, fontFamily = JFonts.Display, fontWeight = FontWeight.SemiBold, fontSize = 20.sp)
            }
            Box(Modifier.weight(1f).fillMaxWidth()) { TrainingTab() }
        }
    }
}

@Composable
private fun stateLine(phase: Phase, online: Boolean, wake: WakeState, wakeActive: Boolean): Pair<String, Color>? = when {
    phase == Phase.Listening -> stringResource(R.string.state_listening) to JColors.Amber
    phase == Phase.Thinking -> stringResource(R.string.state_thinking) to JColors.Ice
    phase == Phase.Speaking -> stringResource(R.string.state_speaking) to JColors.Ice
    !online -> stringResource(R.string.state_offline) to JColors.Red
    wake is WakeState.Paused -> stringResource(R.string.do_not_disturb) to JColors.Mute
    wake is WakeState.Error -> stringResource(R.string.state_wake_error, wake.msg) to JColors.Red
    wakeActive -> stringResource(R.string.state_wake_listening) to JColors.Mute
    else -> null
}

/** The voice tab's header: the figure, small, the name and what it is doing, the actions. */
@Composable
private fun TopBar(
    figure: @Composable () -> Unit,
    state: Pair<String, Color>?,
    title: String,
    keplers: List<SavedServer>,
    activeId: String?,
    onChoose: (String) -> Unit,
    actions: @Composable RowScope.() -> Unit,
) {
    // With more than one Kepler, the title is the switcher: the active one's name, a tap lists the others.
    var choosing by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().padding(start = 10.dp, end = 4.dp, top = 6.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        figure()
        Spacer(Modifier.width(8.dp))
        Column(Modifier.weight(1f)) {
            Box {
                Row(
                    Modifier.clickable(enabled = keplers.size > 1) { choosing = true },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(title, color = JColors.Ink, fontFamily = JFonts.Display, fontWeight = FontWeight.SemiBold, fontSize = 19.sp, maxLines = 1)
                    if (keplers.size > 1) Icon(Icons.Outlined.KeyboardArrowDown, stringResource(R.string.kepler_switch), tint = JColors.Said, modifier = Modifier.size(20.dp))
                }
                DropdownMenu(expanded = choosing, onDismissRequest = { choosing = false }, containerColor = JColors.Sheet) {
                    for (k in keplers) {
                        DropdownMenuItem(
                            text = {
                                Column {
                                    Text(k.label, color = if (k.id == activeId) JColors.Ice else JColors.Ink, fontSize = 15.sp)
                                    Text(k.url.substringAfter("://"), color = JColors.Mute, fontSize = 11.sp, fontFamily = JFonts.Mono, maxLines = 1)
                                }
                            },
                            onClick = {
                                choosing = false
                                if (k.id != activeId) onChoose(k.id)
                            },
                        )
                    }
                }
            }
            state?.let { MonoLabel(it.first, color = it.second, size = 10.sp, spacing = 0.16f) }
        }
        actions()
    }
}

@Composable
private fun NavBar(tabs: List<Tab>, tab: Tab, badges: Map<String, Int>, onSelect: (Tab) -> Unit) {
    Column(Modifier.fillMaxWidth().background(JColors.Bg2)) {
        Box(Modifier.fillMaxWidth().height(1.dp).background(JColors.Line))
        Row(Modifier.fillMaxWidth().height(68.dp).padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            for (t in tabs) NavItem(TAB_ICON.getValue(t), stringResource(t.label), tab == t, badges[t.dest] ?: 0) { onSelect(t) }
        }
    }
}

/** Each tab's icon: the voice, the orbit's sessions, on-call's watch, Teams, the board. */
private val TAB_ICON = mapOf(
    Tab.Assistant to Icons.Outlined.Adjust, Tab.Sessions to Icons.Outlined.Public, Tab.Oncall to Icons.Outlined.MonitorHeart, Tab.Teams to Icons.Outlined.Forum,
    Tab.Backlog to Icons.Outlined.ViewKanban,
)

/** From this width the app lays out for a tablet: the rail. */
val WIDE = 840.dp

/** The tabs on a tablet: a rail down the left edge. */
@Composable
private fun NavRail(tabs: List<Tab>, tab: Tab, badges: Map<String, Int>, onSelect: (Tab) -> Unit) {
    Row(Modifier.fillMaxHeight()) {
        Column(
            Modifier.fillMaxHeight().width(88.dp).background(JColors.Bg2).padding(top = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            for (t in tabs) RailItem(TAB_ICON.getValue(t), stringResource(t.label), tab == t, badges[t.dest] ?: 0) { onSelect(t) }
        }
        Box(Modifier.fillMaxHeight().width(1.dp).background(JColors.Line))
    }
}

@Composable
private fun RailItem(icon: ImageVector, label: String, selected: Boolean, badge: Int, onClick: () -> Unit) {
    Column(
        Modifier.width(76.dp).clip(RoundedCornerShape(14.dp)).clickable(onClick = onClick).padding(vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(
            Modifier
                .size(width = 56.dp, height = 32.dp)
                .clip(RoundedCornerShape(16.dp))
                .background(if (selected) JColors.Ice.copy(alpha = 0.16f) else Color.Transparent),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = null, tint = if (selected) JColors.Ice else JColors.Mute, modifier = Modifier.size(22.dp))
            if (badge > 0) Box(Modifier.align(Alignment.TopEnd).offset(x = (-6).dp)) { CountBadge(badge) }
        }
        Spacer(Modifier.height(4.dp))
        Text(label, color = if (selected) JColors.Ink else JColors.Mute, fontSize = 12.sp, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium)
    }
}

@Composable
private fun RowScope.NavItem(icon: ImageVector, label: String, selected: Boolean, badge: Int, onClick: () -> Unit) {
    Column(
        Modifier.weight(1f).fillMaxHeight().clickable(onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Box(
            Modifier
                .size(width = 56.dp, height = 30.dp)
                .clip(RoundedCornerShape(15.dp))
                .background(if (selected) JColors.Ice.copy(alpha = 0.16f) else Color.Transparent),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = null, tint = if (selected) JColors.Ice else JColors.Mute, modifier = Modifier.size(22.dp))
            if (badge > 0) Box(Modifier.align(Alignment.TopEnd).offset(x = (-8).dp)) { CountBadge(badge) }
        }
        Spacer(Modifier.height(4.dp))
        Text(label, color = if (selected) JColors.Ink else JColors.Mute, fontSize = 12.sp, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium)
    }
}

// ── The voice tab ───────────────────────────────────────────────────────

/**
 * Talking to the assistant: the conversation to read back and follow (its steps as it takes them, the pictures and
 * files sent along), and under it the composer — type, talk, or attach a photo, pictures, files. The figure sits small in
 * the header (TopBar); the desk display keeps the big one.
 */
@Composable
private fun AssistantTab(
    status: ServerStatus?,
    now: Long,
    phoneDnd: Boolean,
    serverDnd: Boolean,
    phase: Phase,
    transcript: List<TranscriptEntry>,
    error: String?,
    onTalk: () -> Unit,
) {
    LaunchedEffect(Unit) { KeplerSession.loadHistory() }
    Column(Modifier.fillMaxSize()) {
        StatusChips(status, now, phoneDnd, serverDnd)
        if (transcript.isEmpty()) {
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) { EmptyLine(stringResource(R.string.transcript_empty)) }
        } else {
            Transcript(transcript, Modifier.weight(1f))
        }
        error?.let { ErrorLine(stringResource(R.string.error_line, it), Modifier.padding(horizontal = 20.dp)) }
        ComposerBar(phase, onTalk)
    }
}

/** The figure in the header: small, a tap stops the answer. Its WebView is laid over this box (AppScreen avatarBounds). */
@Composable
private fun FigureBox(phase: Phase, onAvatarBox: (Rect) -> Unit) {
    Box(
        Modifier
            .size(48.dp)
            .onGloballyPositioned { onAvatarBox(it.boundsInRoot()) }
            .pointerInput(phase) {
                detectTapGestures { if (phase == Phase.Speaking || phase == Phase.Thinking) KeplerSession.interrupt() }
            },
    )
}

@Composable
private fun StatusChips(status: ServerStatus?, now: Long, phoneDnd: Boolean, serverDnd: Boolean) {
    val res = LocalContext.current.resources
    val meeting = MeetingFormat.line(res, status?.nextMeeting, now, withRelative = true)
    val needsYou = status?.needsYou ?: 0
    if (meeting == null && needsYou == 0 && !phoneDnd && !serverDnd) return
    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        meeting?.let { InfoChip(Icons.Outlined.Event, it, JColors.Ice) }
        if (needsYou > 0) InfoChip(Icons.Outlined.MailOutline, MeetingFormat.needsYou(res, needsYou), JColors.Amber)
        if (phoneDnd || serverDnd) InfoChip(
            Icons.Outlined.DoNotDisturbOn,
            stringResource(if (phoneDnd) R.string.do_not_disturb else R.string.dnd_server),
            JColors.Amber,
        )
    }
}

@Composable
private fun InfoChip(icon: ImageVector, text: String, tint: Color) {
    val shape = RoundedCornerShape(10.dp)
    Row(
        Modifier.height(34.dp).clip(shape).background(JColors.Card).border(1.dp, JColors.Line, shape).padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(16.dp))
        Spacer(Modifier.width(8.dp))
        Text(text, color = JColors.Said, fontSize = 13.sp, maxLines = 1)
    }
}

/**
 * The conversation, newest at the bottom. It follows the answer playing while the reader is at the
 * bottom; scrolled up to read, it stays where they are and offers the way back.
 */
@Composable
private fun Transcript(entries: List<TranscriptEntry>, modifier: Modifier) {
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val newestFirst = remember(entries) { entries.asReversed() }
    Box(modifier.fillMaxWidth()) {
        SelectionContainer {
            LazyColumn(
                state = list,
                reverseLayout = true,
                contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = 8.dp, bottom = 12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.fillMaxSize(),
            ) {
                items(newestFirst, key = { it.id }) { if (it.fromOwner) OwnerBubble(it) else AssistantBubble(it) }
            }
        }
        val away by remember { derivedStateOf { list.firstVisibleItemIndex > 0 || list.firstVisibleItemScrollOffset > 80 } }
        // A new entry goes in below the one shown last, and the list keeps that one in place (its key), so at the
        // bottom it slid away from the newest. Whether it follows is the reader's to set: where a scroll ends, not an entry.
        var following by remember { mutableStateOf(true) }
        LaunchedEffect(list) {
            snapshotFlow { list.isScrollInProgress }.collect { if (!it) following = !away }
        }
        val newest = newestFirst.firstOrNull()
        LaunchedEffect(newest?.id) {
            if (newest != null && (following || newest.fromOwner)) list.scrollToItem(0)
        }
        if (away) {
            Row(
                Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 8.dp)
                    .clip(RoundedCornerShape(18.dp))
                    .background(JColors.Sheet)
                    .border(1.dp, JColors.Ice.copy(alpha = 0.35f), RoundedCornerShape(18.dp))
                    .clickable { scope.launch { list.animateScrollToItem(0) } }
                    .padding(horizontal = 14.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null, tint = JColors.Ice, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text(stringResource(R.string.back_to_now), color = JColors.IceHi, fontSize = 13.sp, fontWeight = FontWeight.Medium)
            }
        }
    }
}

/** What the owner said or typed, on the right, with what went along. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun OwnerBubble(e: TranscriptEntry) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        Column(Modifier.fillMaxWidth(0.85f), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (e.attachments.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.End), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    e.attachments.forEach { a ->
                        if (a.thumb != null) Thumb(a.thumb, 112.dp) else FileChip(a.name)
                    }
                }
            }
            if (e.text.isNotBlank()) {
                Text(
                    e.text,
                    color = JColors.Ink, fontSize = 15.sp, lineHeight = 22.sp,
                    modifier = Modifier
                        .clip(RoundedCornerShape(16.dp, 16.dp, 4.dp, 16.dp))
                        .background(JColors.Ice.copy(alpha = 0.14f))
                        .border(1.dp, JColors.Ice.copy(alpha = 0.22f), RoundedCornerShape(16.dp, 16.dp, 4.dp, 16.dp))
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                )
            }
        }
    }
}

/** The assistant's answer, on the left: its steps as it takes them, then what it says — the sentence playing brightest. */
@Composable
private fun AssistantBubble(e: TranscriptEntry) {
    val shape = RoundedCornerShape(16.dp, 16.dp, 16.dp, 4.dp)
    Column(
        Modifier
            .fillMaxWidth(0.92f)
            .clip(shape)
            .background(JColors.Card)
            .border(1.dp, JColors.Line, shape)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (e.steps.isNotEmpty()) Steps(e.id, e.steps, e.live)
        val current = e.current
        when {
            e.text.isNotEmpty() -> Text(
                if (e.live && current != null && e.text.endsWith(current)) {
                    buildAnnotatedString {
                        withStyle(SpanStyle(color = JColors.Said)) { append(e.text.removeSuffix(current)) }
                        withStyle(SpanStyle(color = JColors.Ink)) { append(current) }
                    }
                } else {
                    linked(e.text, JColors.Ice)
                },
                color = JColors.Ink, fontSize = 15.sp, lineHeight = 22.sp,
            )
            e.live && e.pictures.isEmpty() -> Text("…", color = JColors.Mute, fontSize = 15.sp)
        }
        if (e.pictures.isNotEmpty()) AssistantPictures(e.pictures)
    }
}

/** The pictures the assistant showed with an answer: thumbnails, a tap opens one full screen. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AssistantPictures(pictures: List<ChatPicture>) {
    var open by remember { mutableStateOf<ChatPicture?>(null) }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        pictures.forEach { p ->
            val thumb = loadedPicture(p, ChatPictures.THUMB_EDGE)
            when {
                thumb == null -> Box(Modifier.size(160.dp).clip(RoundedCornerShape(12.dp)).background(JColors.Sheet))
                thumb.isFailure -> FileChip(stringResource(R.string.picture_failed))
                else -> Thumb(thumb.getOrThrow(), 160.dp, onClick = { open = p })
            }
        }
    }
    pictures.mapNotNull { it.caption }.forEach { Text(it, color = JColors.Mute, fontSize = 13.sp) }
    open?.let { p -> FullPicture(p) { open = null } }
}

/** A conversation picture as it loads: null meanwhile, then the bitmap or why it failed. */
@Composable
private fun loadedPicture(p: ChatPicture, edge: Int): Result<Bitmap>? {
    val ctx = LocalContext.current
    val state by produceState<Result<Bitmap>?>(null, p.url, edge) {
        value = try {
            Result.success(ChatPictures.load(ctx, p, edge))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }
    return state
}

/** One picture over the whole screen, its caption below; a tap or Back closes it. */
@Composable
private fun FullPicture(p: ChatPicture, onClose: () -> Unit) {
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Column(
            Modifier.fillMaxSize().background(Color.Black).clickable(onClick = onClose).padding(12.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            val full = loadedPicture(p, ChatPictures.FULL_EDGE)
            when {
                full == null -> CircularProgressIndicator(color = JColors.Ice)
                full.isFailure -> Text(stringResource(R.string.picture_failed), color = JColors.Mute, fontSize = 15.sp)
                else -> {
                    val image = remember(full) { full.getOrThrow().asImageBitmap() }
                    Image(image, contentDescription = p.caption, contentScale = ContentScale.Fit, modifier = Modifier.weight(1f, fill = false))
                }
            }
            p.caption?.let { Text(it, color = JColors.Ink, fontSize = 14.sp, modifier = Modifier.padding(top = 10.dp)) }
        }
    }
}

/** The steps of an answer: the last few, the rest a tap away. */
@Composable
private fun Steps(id: Long, steps: List<Step>, live: Boolean) {
    var open by rememberSaveable(id) { mutableStateOf(false) }
    val hidden = if (open) 0 else (steps.size - STEPS_SHOWN).coerceAtLeast(0)
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        if (hidden > 0) {
            Text(
                stringResource(R.string.steps_more, hidden), color = JColors.Ice, fontSize = 12.sp, fontFamily = JFonts.Mono,
                modifier = Modifier.clickable { open = true },
            )
        }
        steps.drop(hidden).forEachIndexed { i, s ->
            val last = live && i == steps.size - hidden - 1
            Row(verticalAlignment = Alignment.CenterVertically) {
                StatusDot(if (last) JColors.Ice else JColors.Dim, pulse = last, size = 5.dp)
                Spacer(Modifier.width(8.dp))
                Text(
                    buildAnnotatedString {
                        withStyle(SpanStyle(color = JColors.Said)) { append(stepName(s.tool)) }
                        if (s.detail.isNotBlank()) withStyle(SpanStyle(color = JColors.Mute)) { append("  ${s.detail}") }
                    },
                    fontSize = 12.sp, fontFamily = JFonts.Mono, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

private const val STEPS_SHOWN = 3

/** A tool as the owner reads it: Kepler's and the plugins' without their server's prefix (mcp__kepler__recallMemory). */
private fun stepName(tool: String): String = tool.substringAfterLast("__")

@Composable
private fun Thumb(bitmap: Bitmap, size: Dp, onClick: (() -> Unit)? = null) {
    val image = remember(bitmap) { bitmap.asImageBitmap() }
    Image(
        image, contentDescription = null, contentScale = ContentScale.Crop,
        modifier = Modifier.size(size).clip(RoundedCornerShape(12.dp)).border(1.dp, JColors.Line, RoundedCornerShape(12.dp))
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier),
    )
}

@Composable
private fun FileChip(name: String, onRemove: (() -> Unit)? = null) {
    val shape = RoundedCornerShape(10.dp)
    Row(
        Modifier.height(40.dp).widthIn(max = 220.dp).clip(shape).background(JColors.Card).border(1.dp, JColors.Edge, shape).padding(start = 10.dp, end = if (onRemove == null) 12.dp else 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.Description, contentDescription = null, tint = JColors.Ice, modifier = Modifier.size(18.dp))
        Spacer(Modifier.width(6.dp))
        Text(name, color = JColors.Said, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
        onRemove?.let { IconButton(onClick = it, modifier = Modifier.size(32.dp)) { Icon(Icons.Outlined.Close, stringResource(R.string.attachment_remove), tint = JColors.Mute, modifier = Modifier.size(16.dp)) } }
    }
}

/**
 * Under the conversation: what goes along (to remove again), the + (camera, photos, files), the text field, and one
 * button for the turn — the mic, send when there is something to send, send what the owner said while they talk, stop
 * while the assistant thinks or speaks.
 */
@Composable
private fun ComposerBar(phase: Phase, onTalk: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val pending by Composer.pending.collectAsState()
    val draft by Composer.draft.collectAsState()
    var menu by remember { mutableStateOf(false) }
    var photoUri by rememberSaveable { mutableStateOf<Uri?>(null) }
    val add: (List<Uri>) -> Unit = { uris ->
        if (uris.isNotEmpty()) scope.launch {
            try { Composer.add(ctx, uris) } catch (e: Exception) { KeplerSession.showError(e.message ?: e.javaClass.simpleName) }
        }
    }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { taken ->
        photoUri?.let { if (taken) add(listOf(it)) }
        photoUri = null
    }
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(Composer.MAX)) { add(it) }
    val files = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { add(it) }
    val listening = phase == Phase.Listening
    val busy = phase == Phase.Thinking || phase == Phase.Speaking
    val hasContent = draft.isNotBlank() || pending.isNotEmpty()
    // Words typed make the button send; a picture or file alone leaves it the mic — a spoken message takes it along
    // (KeplerSession.askAudio). The keyboard's send still sends an attachment without words.
    val typed = draft.isNotBlank()
    val send = {
        KeplerSession.sendText(draft)
        Composer.draft.value = ""
    }

    Column(Modifier.fillMaxWidth().background(JColors.Bg2)) {
        Box(Modifier.fillMaxWidth().height(1.dp).background(JColors.Line))
        if (pending.isNotEmpty()) {
            Row(
                Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 12.dp, end = 12.dp, top = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                pending.forEach { a ->
                    if (a.thumb != null) {
                        Box {
                            Thumb(a.thumb, 64.dp)
                            Box(
                                Modifier.align(Alignment.TopEnd).padding(3.dp).size(22.dp).clip(CircleShape).background(JColors.Panel)
                                    .clickable { Composer.remove(a.id) },
                                contentAlignment = Alignment.Center,
                            ) { Icon(Icons.Outlined.Close, stringResource(R.string.attachment_remove), tint = JColors.Ink, modifier = Modifier.size(14.dp)) }
                        }
                    } else {
                        FileChip(a.name) { Composer.remove(a.id) }
                    }
                }
            }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 8.dp), verticalAlignment = Alignment.Bottom) {
            Box {
                IconButton(onClick = { menu = true }, modifier = Modifier.size(48.dp)) {
                    Icon(Icons.Outlined.Add, stringResource(R.string.attach), tint = JColors.Said, modifier = Modifier.size(26.dp))
                }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, containerColor = JColors.Sheet) {
                    AttachItem(Icons.Outlined.PhotoCamera, stringResource(R.string.attach_camera)) {
                        menu = false
                        val uri = Composer.cameraUri(ctx)
                        photoUri = uri
                        camera.launch(uri)
                    }
                    AttachItem(Icons.Outlined.Image, stringResource(R.string.attach_photos)) {
                        menu = false
                        photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    }
                    AttachItem(Icons.Outlined.AttachFile, stringResource(R.string.attach_file)) {
                        menu = false
                        files.launch(arrayOf("*/*"))
                    }
                }
            }
            val shape = RoundedCornerShape(22.dp)
            BasicTextField(
                value = draft,
                onValueChange = { Composer.draft.value = it },
                textStyle = TextStyle(color = JColors.Ink, fontSize = 15.sp, lineHeight = 21.sp, fontFamily = JFonts.Sans),
                cursorBrush = SolidColor(JColors.Ice),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(onSend = { if (hasContent) send() }),
                maxLines = 5,
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 46.dp)
                    .clip(shape)
                    .background(JColors.Card)
                    .border(1.dp, if (listening) JColors.Amber.copy(alpha = 0.6f) else JColors.Edge, shape)
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                decorationBox = { inner ->
                    if (draft.isEmpty()) Text(
                        stringResource(if (listening) R.string.listening_placeholder else R.string.ask_placeholder),
                        color = if (listening) JColors.Amber else JColors.Placeholder, fontSize = 15.sp,
                    )
                    inner()
                },
            )
            Spacer(Modifier.width(8.dp))
            TurnButton(
                // Words typed always send, also while the assistant thinks or speaks: the new message takes the turn over.
                when {
                    listening -> TurnAction.SendSpoken
                    typed -> TurnAction.Send
                    phase == Phase.Speaking -> TurnAction.Mute
                    busy -> TurnAction.Stop
                    else -> TurnAction.Talk
                },
                onClick = { if (!listening && typed) send() else onTalk() },
            )
        }
    }
}

@Composable
private fun AttachItem(icon: ImageVector, label: String, onClick: () -> Unit) {
    DropdownMenuItem(
        text = { Text(label, color = JColors.Ink, fontSize = 15.sp) },
        leadingIcon = { Icon(icon, contentDescription = null, tint = JColors.Ice, modifier = Modifier.size(20.dp)) },
        onClick = onClick,
    )
}

private enum class TurnAction { Talk, Send, SendSpoken, Mute, Stop }

/** One button for the turn; amber and breathing while the owner talks. */
@Composable
private fun TurnButton(action: TurnAction, onClick: () -> Unit) {
    val pulse = rememberInfiniteTransition(label = "turn")
    val glow by pulse.animateFloat(
        initialValue = 1f, targetValue = 1.12f,
        animationSpec = infiniteRepeatable(tween(700), RepeatMode.Reverse), label = "glow",
    )
    val (fill, tint) = when (action) {
        TurnAction.SendSpoken -> JColors.Amber to JColors.OnAmber
        TurnAction.Stop, TurnAction.Mute -> JColors.Ice.copy(alpha = 0.16f) to JColors.Ink
        else -> JColors.Ice to JColors.OnIce
    }
    val ringed = action == TurnAction.Stop || action == TurnAction.Mute
    Box(
        Modifier
            .size(48.dp)
            .scale(if (action == TurnAction.SendSpoken) glow else 1f)
            .clip(CircleShape)
            .background(fill)
            .border(if (ringed) 1.5.dp else 0.dp, if (ringed) JColors.Ice else Color.Transparent, CircleShape)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        when (action) {
            TurnAction.Talk -> Icon(Icons.Filled.Mic, stringResource(R.string.talk_to_assistant), tint = tint, modifier = Modifier.size(24.dp))
            TurnAction.Stop -> Icon(Icons.Filled.Stop, stringResource(R.string.stop_assistant), tint = tint, modifier = Modifier.size(24.dp))
            TurnAction.Mute -> Icon(Icons.AutoMirrored.Filled.VolumeOff, stringResource(R.string.mute_assistant), tint = tint, modifier = Modifier.size(24.dp))
            else -> Icon(Icons.AutoMirrored.Filled.Send, stringResource(R.string.send), tint = tint, modifier = Modifier.size(22.dp))
        }
    }
}

// ── Settings ────────────────────────────────────────────────────────────

/** What OpenAI has cost this month (GET /api/openai/costs), read each time the settings open; the server caches it. */
@Composable
private fun OpenAICostsLine(server: ServerConfig) {
    // null while reading; the line to show, or a failure's reason (Result.failure).
    val costs by produceState<Result<OpenAICosts>?>(null, server) {
        value = try {
            Result.success(serverJson.decodeFromString(OpenAICosts.serializer(), Server.get(server, "/api/openai/costs")))
        } catch (e: CancellationException) {
            throw e
        } catch (e: ServerHttpException) {
            // The server says why in { error }: that, not the raw body.
            val why = runCatching { serverJson.parseToJsonElement(e.body).jsonObject["error"]?.jsonPrimitive?.content }.getOrNull()
            Result.failure(IllegalStateException(why ?: e.message))
        } catch (e: Exception) {
            Result.failure(e)
        }
    }
    val c = costs
    when {
        c == null -> Text(stringResource(R.string.openai_costs_loading), color = JColors.Mute, fontSize = 14.sp)
        c.isFailure -> ErrorLine(stringResource(R.string.openai_costs_failed, c.exceptionOrNull()!!.let { it.message ?: it.javaClass.simpleName }), Modifier.fillMaxWidth())
        !c.getOrThrow().configured -> Text(stringResource(R.string.openai_costs_unconfigured), color = JColors.Mute, fontSize = 13.sp, lineHeight = 18.sp)
        else -> Text(
            stringResource(R.string.openai_costs, String.format(Locale.US, "%.2f", c.getOrThrow().totalUsd)),
            color = JColors.Ink, fontSize = 14.sp,
        )
    }
}

// "Messages at once" (InstantService). Turned on, Android asks to leave the app out of battery saving: a sleeping phone
// cuts off the network of an app that is not.
@Composable
private fun InstantSettings() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val on by remember { Settings.instant(ctx) }.collectAsState(initial = false)
    FieldLabel(stringResource(R.string.instant))
    Text(stringResource(R.string.instant_hint), color = JColors.Mute, fontSize = 12.sp, lineHeight = 17.sp)
    SetupAction(stringResource(if (on) R.string.instant_turn_off else R.string.instant_turn_on), Modifier.fillMaxWidth()) {
        val turnOff = on // the state changes with the next line
        scope.launch {
            Settings.setInstant(ctx, !turnOff)
            if (turnOff) {
                InstantService.stop(ctx)
            } else {
                InstantService.ensure(ctx)
                val power = ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
                if (!power.isIgnoringBatteryOptimizations(ctx.packageName)) {
                    ctx.startActivity(Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${ctx.packageName}")))
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SettingsSheet(
    server: ServerConfig,
    pairLink: ServerConfig?,
    onSaveServer: (ServerConfig) -> Unit,
    onDesk: () -> Unit,
    onTraining: () -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = JColors.Sheet,
        contentColor = JColors.Ink,
        scrimColor = Color(0xA8030509),
    ) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 24.dp).imePadding(),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text(stringResource(R.string.settings), color = JColors.Ink, fontFamily = JFonts.Display, fontWeight = FontWeight.SemiBold, fontSize = 21.sp)
            KeplerList()
            if (Whereabouts.offered(LocalContext.current)) WhereaboutsSettings()
            FieldLabel(stringResource(R.string.settings_add_kepler))
            Text(stringResource(R.string.settings_add_kepler_hint), color = JColors.Mute, fontSize = 12.sp, lineHeight = 17.sp)
            ServerSetup(current = null, prefill = pairLink, onSaved = onSaveServer)
            Box(Modifier.fillMaxWidth().height(1.dp).background(JColors.Line))
            OpenAICostsLine(server)
            Box(Modifier.fillMaxWidth().height(1.dp).background(JColors.Line))
            InstantSettings()
            Box(Modifier.fillMaxWidth().height(1.dp).background(JColors.Line))
            WakeWordSettings()
            Box(Modifier.fillMaxWidth().height(1.dp).background(JColors.Line))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                SetupAction(stringResource(R.string.desk_display), Modifier.weight(1f)) {
                    onDismiss()
                    onDesk()
                }
                SetupAction(stringResource(R.string.clear_transcript), Modifier.weight(1f)) { KeplerSession.clearSession() }
            }
            SetupAction(stringResource(R.string.knowledge_training), Modifier.fillMaxWidth()) {
                onDismiss()
                onTraining()
            }
        }
    }
}
