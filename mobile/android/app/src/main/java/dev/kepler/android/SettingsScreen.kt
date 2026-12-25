package dev.kepler.android

import android.Manifest
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.PowerManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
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
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.DesktopWindows
import androidx.compose.material.icons.outlined.Hearing
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Place
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// The app's own settings, in the look of the orbit's on the phone (media/touch.css .o-settings): a page a level, rows a
// thumb high in boxes without lines around them. What a tap starts runs in KeplerSession.scope: a page's own ends with Back,
// in the middle of it.

private val Page = Color(0xFF05070D)
private val Area = Color(0xFF0B0F1A)
private val Hair = Color(0x17C8D7FF)
private val Fill = Color(0x14C8D7FF)
private val Chosen = Color(0xFF1B2540)

private const val HOME = ""
private const val ADD = "add"
private const val WHERE = "where"
private const val WAKE = "wake"
private const val KEPLER = "kepler:" // … and its id

/** Over the whole app: the list, and a page for each Kepler, for adding one, for the whereabouts and for the wake word. */
@Composable
fun SettingsScreen(server: ServerConfig, pairLink: ServerConfig?, onSaveServer: (ServerConfig) -> Unit, onPairLinkDone: () -> Unit, onDesk: () -> Unit, onTraining: () -> Unit, onDismiss: () -> Unit) {
    val ctx = LocalContext.current
    val keplers by remember { Settings.servers(ctx) }.collectAsState(initial = emptyList())
    val active by remember { Settings.activeServer(ctx) }.collectAsState(initial = null)
    var page by rememberSaveable { mutableStateOf(HOME) }
    LaunchedEffect(pairLink) { if (pairLink != null) page = ADD }
    val back = {
        if (page == ADD && pairLink != null) onPairLinkDone() // not taken: the next one is added from scratch
        if (page == HOME) onDismiss() else page = HOME
    }
    BackHandler { back() }
    val homeScroll = rememberScrollState() // the list comes back where it was
    Column(Modifier.fillMaxSize().background(Page).pointerInput(Unit) { detectTapGestures { } }.systemBarsPadding().imePadding(), horizontalAlignment = Alignment.CenterHorizontally) {
        AnimatedContent(
            page, label = "settings",
            transitionSpec = { (fadeIn(tween(180)) + slideInHorizontally(tween(180)) { if (targetState == HOME) -it / 14 else it / 14 }) togetherWith fadeOut(tween(60)) },
        ) { at ->
            val kepler = keplers.firstOrNull { KEPLER + it.id == at }
            Column(Modifier.widthIn(max = 720.dp).fillMaxSize()) {
                Row(Modifier.fillMaxWidth().height(60.dp).padding(start = 4.dp, end = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconAction(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.back), onClick = back)
                    Text(
                        when (at) {
                            HOME -> stringResource(R.string.settings_phone)
                            ADD -> stringResource(R.string.settings_add_kepler)
                            WHERE -> stringResource(R.string.where_title)
                            WAKE -> stringResource(R.string.wake_word)
                            else -> kepler?.label.orEmpty()
                        },
                        color = JColors.Ink, fontFamily = JFonts.Display, fontWeight = FontWeight.SemiBold, fontSize = 20.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(start = 4.dp),
                    )
                }
                Column(
                    Modifier.weight(1f).fillMaxWidth().verticalScroll(if (at == HOME) homeScroll else rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 32.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    when (at) {
                        HOME -> HomePage(keplers, active, server, open = { page = it }, onDesk = { onDismiss(); onDesk() }, onTraining = { onDismiss(); onTraining() })
                        ADD -> {
                            SetHint(stringResource(R.string.settings_add_kepler_hint))
                            ServerSetup(current = null, prefill = pairLink, onSaved = onSaveServer)
                        }
                        WHERE -> WherePage(keplers)
                        WAKE -> WakeWordSettings()
                        else -> kepler?.let { KeplerPage(it, it.id == active?.id, onRemoved = { page = HOME }) }
                    }
                }
            }
        }
    }
}

@Composable
private fun HomePage(keplers: List<SavedServer>, active: SavedServer?, server: ServerConfig, open: (String) -> Unit, onDesk: () -> Unit, onTraining: () -> Unit) {
    val ctx = LocalContext.current
    val words by WakeModels.words.collectAsState()
    val ready by WakeModels.ready.collectAsState()
    val chosen by Settings.wakeWord(ctx).collectAsState(initial = null)
    SetBox {
        for (k in keplers) {
            GoRow(k.label, k.url.substringAfter("://"), Icons.Outlined.Computer, end = if (k.id == active?.id && keplers.size > 1) stringResource(R.string.kepler_active) else null) { open(KEPLER + k.id) }
            HairLine()
        }
        GoRow(stringResource(R.string.settings_add_kepler), null, Icons.Outlined.Add) { open(ADD) }
    }
    SetBox {
        if (Whereabouts.offered(ctx)) {
            val off = stringResource(R.string.where_off)
            val home = stringResource(R.string.where_home)
            val exact = stringResource(R.string.where_exact)
            var may by remember { mutableStateOf(Whereabouts.may(ctx)) }
            LifecycleResumeEffect(Unit) { may = Whereabouts.may(ctx); onPauseOrDispose {} }
            val shared = keplers.filter { it.share != Share.Off }
            val says = if (shared.isEmpty()) off else if (!may) stringResource(R.string.where_not_allowed) else shared.joinToString(" · ") { "${it.label}: ${if (it.share == Share.Home) home else exact}" }
            GoRow(stringResource(R.string.where_title), says, Icons.Outlined.Place) { open(WHERE) }
            HairLine()
        }
        InstantRow()
        HairLine()
        GoRow(stringResource(R.string.wake_word), if (ready) chosen?.takeIf { it in words } ?: words.firstOrNull() else stringResource(R.string.wake_none), Icons.Outlined.Hearing) { open(WAKE) }
    }
    SetBox {
        GoRow(stringResource(R.string.desk_display), stringResource(R.string.desk_display_hint), Icons.Outlined.DesktopWindows, onClick = onDesk)
        HairLine()
        GoRow(stringResource(R.string.knowledge_training), stringResource(R.string.knowledge_training_hint), Icons.Outlined.Psychology, onClick = onTraining)
    }
    var cleared by remember { mutableStateOf(false) }
    SetBox {
        Armed { armed, tap ->
            SetRow(
                if (cleared) stringResource(R.string.transcript_cleared) else stringResource(if (armed) R.string.kepler_remove_confirm else R.string.clear_transcript),
                stringResource(R.string.clear_transcript_hint), Icons.Outlined.DeleteOutline, titleColor = if (armed) JColors.Red else JColors.Ink,
            ) { cleared = false; if (tap()) { KeplerSession.clearSession(); cleared = true } }
        }
    }
    Column(Modifier.padding(horizontal = 4.dp)) { OpenAICostsLine(server) }
}

/** One Kepler: its name on this phone, whether the app talks to it, and the way to part from it. */
@Composable
private fun KeplerPage(k: SavedServer, isActive: Boolean, onRemoved: () -> Unit) {
    val ctx = LocalContext.current.applicationContext
    var typed by rememberSaveable(k.id) { mutableStateOf<String?>(null) } // null: its name as it is, which may still arrive from its computer
    var removed by remember { mutableStateOf(false) }
    val keep by rememberUpdatedState { val n = typed?.trim().orEmpty(); if (!removed && n.isNotEmpty() && n != k.label) KeplerSession.scope.launch { Settings.setServerName(ctx, k.id, n) } }
    DisposableEffect(k.id) { onDispose { keep() } } // left with the keyboard still open: kept as well
    SetBox {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SetTitle(stringResource(R.string.kepler_name))
                JTextField(typed ?: k.label, { typed = it }, placeholder = "", imeAction = ImeAction.Done, onIme = { keep() }, maxLength = 24)
            }
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                SetTitle(stringResource(R.string.kepler_address))
                SetNote(k.url)
            }
        }
    }
    SetBox {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                SetTitle(stringResource(if (isActive) R.string.kepler_is_main else R.string.kepler_is_other))
                SetNote(stringResource(R.string.kepler_main_hint))
            }
            if (!isActive) SetButton(stringResource(R.string.kepler_make_main), Modifier.fillMaxWidth(), look = Look.Go) { KeplerSession.scope.launch { Keplers.activate(ctx, k.id) } }
        }
    }
    SetBox {
        Armed { armed, tap ->
            SetRow(
                stringResource(if (armed) R.string.kepler_remove_confirm else R.string.kepler_remove_this), stringResource(R.string.kepler_remove_hint), Icons.Outlined.DeleteOutline,
                titleColor = JColors.Red,
            ) { if (tap()) { removed = true; KeplerSession.scope.launch { Keplers.remove(ctx, k.id) }; onRemoved() } }
        }
    }
}

/**
 * What each Kepler may know of where the owner is (Whereabouts). Android is asked only once something other than off is
 * chosen: first for the place, then for it while the app is closed.
 */
@Composable
private fun WherePage(keplers: List<SavedServer>) {
    val ctx = LocalContext.current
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
    SetHint(stringResource(R.string.where_hint))
    if (shared && !always) SetBox {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            SetNote(stringResource(if (may) R.string.where_open_only else R.string.where_refused), JColors.Amber)
            SetButton(stringResource(R.string.where_phone_settings), Modifier.fillMaxWidth()) {
                ctx.startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", ctx.packageName, null)))
            }
        }
    }
    for (k in keplers) SetBox {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            SetTitle(k.label)
            Choice(listOf(Share.Off to stringResource(R.string.where_off), Share.Home to stringResource(R.string.where_home), Share.Exact to stringResource(R.string.where_exact)), k.share) { share ->
                KeplerSession.scope.launch { Whereabouts.share(ctx.applicationContext, k.id, share) } // it goes on when the settings close
                if (share != Share.Off && !Whereabouts.may(ctx)) place.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
                else if (share != Share.Off && !Whereabouts.always(ctx)) closedToo.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
            }
            SetNote(stringResource(when (k.share) { Share.Off -> R.string.where_off_note; Share.Home -> R.string.where_home_note; Share.Exact -> R.string.where_exact_note }))
        }
    }
    if (shared && may) SetBox {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            val says = when { mark == HomeMark.Lost -> R.string.where_lost; mark == HomeMark.Vague -> R.string.where_vague; home == null -> R.string.where_no_home; else -> R.string.where_has_home }
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                SetTitle(stringResource(R.string.where_your_home))
                SetNote(stringResource(says), if (says == R.string.where_has_home) JColors.Mute else JColors.Amber)
            }
            SetButton(stringResource(if (finding) R.string.where_finding else R.string.where_this_is_home), Modifier.fillMaxWidth(), look = if (home == null) Look.Go else Look.Plain, enabled = !finding) {
                finding = true
                KeplerSession.scope.launch { try { mark = Whereabouts.setHome(ctx.applicationContext) } finally { finding = false } }
            }
        }
    }
}

/** Messages within seconds while the app is closed (InstantService); Android is asked to let it run. */
@Composable
private fun InstantRow() {
    val ctx = LocalContext.current
    val on by remember { Settings.instant(ctx) }.collectAsState(initial = false)
    SwitchRow(stringResource(R.string.instant), stringResource(R.string.instant_hint), Icons.Outlined.Notifications, on) { want ->
        KeplerSession.scope.launch {
            Settings.setInstant(ctx, want)
            if (!want) {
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

// ── the building blocks ──

@Composable
fun SetBox(content: @Composable ColumnScope.() -> Unit) = Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Area), content = content)

@Composable
fun HairLine() = Box(Modifier.fillMaxWidth().height(1.dp).background(Hair))

@Composable
fun SetSection(text: String) = Text(text, color = JColors.Said, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 4.dp, end = 4.dp, top = 8.dp))

@Composable
fun SetTitle(text: String, color: Color = JColors.Ink) = Text(text, color = color, fontSize = 16.sp, lineHeight = 21.sp, fontWeight = FontWeight.SemiBold)

@Composable
fun SetNote(text: String, color: Color = JColors.Mute) = Text(text, color = color, fontSize = 13.5.sp, lineHeight = 19.sp)

/** What a page is for, over its boxes. */
@Composable
fun SetHint(text: String) = Text(text, color = JColors.Mute, fontSize = 14.5.sp, lineHeight = 21.sp, modifier = Modifier.padding(horizontal = 4.dp))

@Composable
private fun RowScaffold(title: String, note: String?, icon: ImageVector?, modifier: Modifier, titleColor: Color = JColors.Ink, end: @Composable () -> Unit = {}) {
    Row(modifier.fillMaxWidth().heightIn(min = 68.dp).padding(start = 16.dp, end = 14.dp, top = 11.dp, bottom = 11.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        icon?.let { Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) { Icon(it, contentDescription = null, tint = if (titleColor == JColors.Red) JColors.Red else JColors.Ice, modifier = Modifier.size(23.dp)) } }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            SetTitle(title, titleColor)
            note?.let { SetNote(it) }
        }
        end()
    }
}

/** A row that does something. */
@Composable
fun SetRow(title: String, note: String?, icon: ImageVector? = null, titleColor: Color = JColors.Ink, onClick: () -> Unit) =
    RowScaffold(title, note, icon, Modifier.clickable(role = Role.Button, onClick = onClick), titleColor)

/** A row that leads to a page. */
@Composable
fun GoRow(title: String, note: String?, icon: ImageVector? = null, end: String? = null, onClick: () -> Unit) =
    RowScaffold(title, note, icon, Modifier.clickable(role = Role.Button, onClick = onClick)) {
        end?.let { Text(it, color = JColors.Green, fontSize = 13.sp, fontWeight = FontWeight.Medium) }
        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = JColors.Dim, modifier = Modifier.size(24.dp))
    }

/** A row that is a switch, all of it. */
@Composable
fun SwitchRow(title: String, note: String?, icon: ImageVector?, on: Boolean, onChange: (Boolean) -> Unit) =
    RowScaffold(title, note, icon, Modifier.toggleable(value = on, role = Role.Switch, onValueChange = onChange)) {
        val shape = RoundedCornerShape(15.dp)
        Box(
            Modifier.size(52.dp, 30.dp).clip(shape).background(if (on) JColors.Ice.copy(alpha = 0.18f) else JColors.Bg).border(1.dp, if (on) JColors.Ice.copy(alpha = 0.45f) else JColors.Edge, shape).padding(5.dp),
            contentAlignment = if (on) Alignment.CenterEnd else Alignment.CenterStart,
        ) { Box(Modifier.size(20.dp).clip(CircleShape).background(if (on) JColors.Ice else JColors.Mute)) }
    }

/** One of a few, side by side. */
@Composable
fun <T> Choice(options: List<Pair<T, String>>, selected: T, enabled: Boolean = true, onSelect: (T) -> Unit) {
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Fill).padding(4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        for ((value, label) in options) {
            val on = value == selected
            Box(
                Modifier.weight(1f).heightIn(min = 46.dp).clip(RoundedCornerShape(12.dp)).background(if (on) Chosen else Color.Transparent)
                    .selectable(selected = on, enabled = enabled, role = Role.RadioButton) { onSelect(value) }.padding(horizontal = 6.dp, vertical = 4.dp),
                contentAlignment = Alignment.Center,
            ) { Text(label, color = if (on) JColors.Ink else JColors.Said, fontSize = 14.5.sp, lineHeight = 18.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center) }
        }
    }
}

enum class Look { Go, Plain }

@Composable
fun SetButton(label: String, modifier: Modifier = Modifier, look: Look = Look.Plain, enabled: Boolean = true, onClick: () -> Unit) {
    Box(
        modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(14.dp)).background(if (!enabled) Fill.copy(alpha = 0.04f) else if (look == Look.Go) JColors.Ice else Fill)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 14.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) { Text(label, color = if (!enabled) JColors.Dim else if (look == Look.Go) JColors.OnIce else JColors.Ink, fontSize = 15.sp, lineHeight = 19.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center) }
}

/** What cannot be taken back asks for a second tap within four seconds: content(armed, tap), tap() says whether it was the second. */
@Composable
fun Armed(content: @Composable (Boolean, () -> Boolean) -> Unit) {
    var armed by remember { mutableStateOf(false) }
    LaunchedEffect(armed) { if (armed) { delay(4000); armed = false } }
    content(armed) { val second = armed; armed = !second; second }
}
