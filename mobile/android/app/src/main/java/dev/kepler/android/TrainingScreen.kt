package dev.kepler.android

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.QuestionMark
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.math.abs

/**
 * Training: the knowledge questions as a stack to swipe through on the couch or on a train —
 * right True, left False; Backlog, Don't know and the owner's own words below the card; Help me's recommendation on
 * it, the button where it has none yet. The stack and the answers on their way outlast a dead zone (TrainingStore).
 */
@Composable
fun TrainingTab() {
    val view by DeckStore.view.collectAsState()
    val training by TrainingStore.state.collectAsState()
    val round by TrainingStore.round.collectAsState()
    val sending by TrainingStore.sending.collectAsState()
    val online = view.online
    val stack = training.stack
    val top = stack.firstOrNull()
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()

    var boxW by remember { mutableFloatStateOf(1000f) }
    var boxH by remember { mutableFloatStateOf(1600f) }
    // The top card's way: dragged sideways, flown off on an answer.
    var dragX by remember(top?.checkId) { mutableFloatStateOf(0f) }
    var dragY by remember(top?.checkId) { mutableFloatStateOf(0f) }
    var armed by remember(top?.checkId) { mutableStateOf(false) }
    var leaving by remember(top?.checkId) { mutableStateOf(false) }
    var words by remember { mutableStateOf<Pair<TrainingCard, String>?>(null) }
    val threshold = boxW * 0.28f

    val fly: (TrainingCard, String, Float, Float) -> Unit = fly@{ card, text, toX, toY ->
        if (leaving) return@fly
        leaving = true
        Haptics.soft(ctx)
        scope.launch {
            coroutineScope {
                launch { animate(dragX, toX, animationSpec = tween(240)) { v, _ -> dragX = v } }
                launch { animate(dragY, toY, animationSpec = tween(240)) { v, _ -> dragY = v } }
            }
            TrainingStore.answer(card, text)
        }
    }
    // The server's own option text: it reads "True", "Backlog", "Don't know".
    val option = { card: TrainingCard, name: String -> card.options.firstOrNull { it.equals(name, ignoreCase = true) } }

    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 620.dp).fillMaxHeight().padding(horizontal = 16.dp)) {
            ScreenTitle(
                stringResource(R.string.training),
                if (stack.isEmpty()) null else stack.count { it.help?.state == "done" }.let { advised ->
                    val verified = stack.count { it.help?.state == "done" && it.help.verified }
                    stringResource(R.string.training_caption, stack.size, verified, advised - verified)
                },
            )
            TrainingStatus(view, training, online)

            Box(
                Modifier.weight(1f).fillMaxWidth().padding(top = 14.dp, bottom = 6.dp).onSizeChanged { boxW = it.width.toFloat(); boxH = it.height.toFloat() },
                contentAlignment = Alignment.Center,
            ) {
                if (top == null) {
                    RoundEnd(round, training.outbox.size)
                } else {
                    val progress = (abs(dragX) / threshold).coerceIn(0f, 1f)
                    stack.getOrNull(2)?.let { BehindCard(it, 2f - progress) }
                    stack.getOrNull(1)?.let { BehindCard(it, 1f - progress) }
                    val tint = if (dragX >= 0f) JColors.Green else JColors.Red
                    val shape = RoundedCornerShape(24.dp)
                    Box(
                        Modifier
                            .fillMaxSize()
                            .pointerInput(top.checkId, threshold) {
                                detectHorizontalDragGestures(
                                    onDragEnd = {
                                        when {
                                            dragX > threshold -> option(top, "True")?.let { fly(top, it, boxW * 1.4f, dragY) }
                                            dragX < -threshold -> option(top, "False")?.let { fly(top, it, -boxW * 1.4f, dragY) }
                                            else -> scope.launch { animate(dragX, 0f, animationSpec = spring(dampingRatio = 0.55f, stiffness = 500f)) { v, _ -> dragX = v } }
                                        }
                                    },
                                    onDragCancel = { scope.launch { animate(dragX, 0f, animationSpec = spring(dampingRatio = 0.55f)) { v, _ -> dragX = v } } },
                                ) { change, dx ->
                                    if (leaving) return@detectHorizontalDragGestures
                                    change.consume()
                                    dragX += dx
                                    val past = abs(dragX) > threshold
                                    if (past && !armed) Haptics.tick(ctx)
                                    armed = past
                                }
                            }
                            .graphicsLayer { translationX = dragX; translationY = dragY; rotationZ = dragX / boxW * 14f }
                            .clip(shape)
                            .background(Brush.verticalGradient(listOf(Color(0xFF121B30), JColors.Card)))
                            .border(1.5.dp, if (progress > 0f) tint.copy(alpha = 0.3f + 0.6f * progress) else JColors.Edge, shape),
                    ) {
                        QuestionFace(top, stack.size, onWords = { words = top to it })
                        if (dragX > 0f) Stamp(stringResource(R.string.training_stamp_true), JColors.Green, progress, -12f, Modifier.align(Alignment.TopStart).padding(18.dp))
                        if (dragX < 0f) Stamp(stringResource(R.string.training_stamp_false), JColors.Red, progress, 12f, Modifier.align(Alignment.TopEnd).padding(18.dp))
                    }
                }
            }

            if (top != null) {
                // Only a verified recommendation marks its button: a lean must not steer a quick swipe.
                val rec = top.help?.takeIf { it.state == "done" && it.verified }?.recommend
                Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
                    option(top, "False")?.let { RoundAction(Icons.Rounded.Close, it, JColors.Red, 62.dp, rec == "false") { fly(top, it, -boxW * 1.4f, 0f) } }
                    option(top, "Backlog")?.let { RoundAction(Icons.Outlined.Inventory2, it, JColors.Amber, 50.dp, rec == "backlog") { fly(top, it, 0f, -boxH * 1.2f) } }
                    option(top, "Don't know")?.let { RoundAction(Icons.Rounded.QuestionMark, it, JColors.Said, 50.dp, false) { fly(top, it, 0f, boxH * 1.2f) } }
                    RoundAction(Icons.Outlined.Edit, stringResource(R.string.training_own_words), JColors.Ice, 50.dp, rec == "text") {
                        words = top to (top.help?.takeIf { it.state == "done" && it.recommend == "text" }?.text ?: "")
                    }
                    option(top, "True")?.let { RoundAction(Icons.Rounded.Check, it, JColors.Green, 62.dp, rec == "true") { fly(top, it, boxW * 1.4f, 0f) } }
                }
            }
            UndoBar(training, sending)
        }
    }

    words?.let { (card, initial) ->
        WordsSheet(initial, onDismiss = { words = null }) { text ->
            words = null
            TrainingStore.answer(card, text)
        }
    }
}

/** Where the answers stand: on their way, waiting for the server, refused. */
@Composable
private fun TrainingStatus(view: DeckView, training: TrainingStore.Training, online: Boolean) {
    val waiting = training.outbox.size
    when {
        view.snapshot == null && view.error == null && training.cards.isEmpty() ->
            MonoLabel(stringResource(R.string.training_loading), size = 10.sp, spacing = 0.14f, modifier = Modifier.padding(top = 8.dp))
        !online -> MonoLabel(
            if (waiting > 0) stringResource(R.string.training_offline_waiting, waiting) else stringResource(R.string.training_offline),
            color = JColors.Amber, size = 10.sp, spacing = 0.12f, modifier = Modifier.padding(top = 8.dp),
        )
        waiting > 0 -> MonoLabel(stringResource(R.string.training_on_their_way, waiting), size = 10.sp, spacing = 0.12f, modifier = Modifier.padding(top = 8.dp))
    }
    training.error?.let { ErrorLine(stringResource(R.string.training_refused, it), Modifier.clickable { TrainingStore.clearError() }) }
}

/**
 * The card's face: what kind of question, the question, the advice, then where it is from and what the checker found —
 * the advice first: below a long context it would sit under the card's edge on a tablet.
 */
@Composable
private fun QuestionFace(card: TrainingCard, left: Int, onWords: (String) -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 22.dp, vertical = 20.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            MonoLabel(
                stringResource(if (card.sample) R.string.training_sample else R.string.training_fact_check),
                color = if (card.sample) JColors.Amber else JColors.Ice, size = 10.sp, spacing = 0.16f, modifier = Modifier.weight(1f),
            )
            MonoLabel(stringResource(R.string.training_left, left), size = 10.sp, spacing = 0.12f)
        }
        Text(card.question, color = JColors.Ink, fontSize = 20.sp, lineHeight = 28.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(top = 16.dp))
        Advice(card, onWords, Modifier.padding(top = 16.dp))
        card.result?.takeIf { it.isNotBlank() }?.let {
            Text(it, color = JColors.Said, fontSize = 13.5.sp, lineHeight = 20.sp, modifier = Modifier.padding(top = 14.dp))
        }
    }
}

/**
 * Help me on the card: what it recommends and why — in amber when a source decided it, muted as a lean when the run could
 * not check it —, while it reads, or the button (a run reads the sources).
 */
@Composable
private fun Advice(card: TrainingCard, onWords: (String) -> Unit, modifier: Modifier) {
    val h = card.help ?: return
    val commands by DeckStore.commands.collectAsState()
    val cmd = commands[DeckStore.commandKey("help", "check-${card.checkId}")]
    Column(modifier.fillMaxWidth()) {
        when (h.state) {
            "done" -> {
                val shape = RoundedCornerShape(16.dp)
                val accent = if (h.verified) JColors.Amber else JColors.Said
                Column(
                    Modifier.fillMaxWidth().clip(shape)
                        .background(if (h.verified) JColors.Amber.copy(alpha = 0.07f) else Color.Transparent)
                        .border(1.dp, if (h.verified) JColors.Amber.copy(alpha = 0.45f) else JColors.Edge, shape)
                        .padding(14.dp),
                ) {
                    MonoLabel(stringResource(if (h.verified) R.string.training_recommends else R.string.training_leans), color = if (h.verified) JColors.Amber else JColors.Mute, size = 9.5.sp, spacing = 0.16f)
                    Text(adviceLabel(h.recommend), color = accent, fontFamily = JFonts.Display, fontWeight = FontWeight.SemiBold, fontSize = 22.sp, modifier = Modifier.padding(top = 4.dp))
                    h.text?.takeIf { h.recommend == "text" && it.isNotBlank() }?.let { w ->
                        Text(w, color = JColors.Ink, fontSize = 15.sp, lineHeight = 22.sp, modifier = Modifier.padding(top = 6.dp))
                        Text(stringResource(R.string.training_use_words), color = JColors.Ice, fontSize = 13.sp, fontWeight = FontWeight.Medium, modifier = Modifier.clickable { onWords(w) }.padding(vertical = 6.dp))
                    }
                    h.reason?.let { Text(it, color = JColors.Said, fontSize = 13.5.sp, lineHeight = 20.sp, modifier = Modifier.padding(top = 6.dp)) }
                    h.source?.let { Text(it, color = JColors.Mute, fontFamily = JFonts.Mono, fontSize = 11.sp, lineHeight = 16.sp, modifier = Modifier.padding(top = 6.dp)) }
                }
            }
            "running" -> Row(verticalAlignment = Alignment.CenterVertically) {
                StatusDot(JColors.Ice, pulse = true)
                Spacer(Modifier.width(10.dp))
                MonoLabel(stringResource(R.string.training_help_running), color = JColors.Ice, size = 10.sp, spacing = 0.12f)
            }
            else -> {
                val busy = cmd?.status == DeckCommandStatus.Pending
                val shape = RoundedCornerShape(12.dp)
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 44.dp)
                        .clip(shape)
                        .border(1.dp, JColors.Edge, shape)
                        .clickable(enabled = !busy) { DeckStore.sendCommand("help", buildJsonObject { put("checkId", card.checkId) }) }
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(stringResource(if (busy) R.string.training_asking else R.string.training_help_me), color = if (busy) JColors.Mute else JColors.IceHi, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                    Spacer(Modifier.width(10.dp))
                    Text(stringResource(R.string.training_help_hint), color = JColors.Mute, fontSize = 12.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                if (h.state == "failed") ErrorLine(h.error ?: stringResource(R.string.training_help_none))
            }
        }
        if (cmd?.status == DeckCommandStatus.Failed) ErrorLine(stringResource(R.string.training_help_failed, cmd.error.orEmpty()))
    }
}

@Composable
private fun adviceLabel(recommend: String?): String = when (recommend) {
    "true" -> stringResource(R.string.training_advice_true)
    "false" -> stringResource(R.string.training_advice_false)
    "backlog" -> stringResource(R.string.training_advice_backlog)
    "text" -> stringResource(R.string.training_advice_text)
    else -> recommend.orEmpty()
}

/** A card further down the stack: smaller, lower, fainter — it moves up as the top one goes. */
@Composable
private fun BehindCard(card: TrainingCard, depth: Float) {
    val shape = RoundedCornerShape(24.dp)
    Box(
        Modifier
            .fillMaxSize()
            .graphicsLayer {
                val s = 1f - 0.05f * depth
                scaleX = s
                scaleY = s
                translationY = 16.dp.toPx() * depth
                alpha = 1f - 0.32f * depth
            }
            .clip(shape)
            .background(JColors.Card)
            .border(1.dp, JColors.Edge, shape),
    ) {
        Text(
            card.question, color = JColors.Said, fontSize = 18.sp, lineHeight = 26.sp, maxLines = 4, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 22.dp).padding(top = 48.dp),
        )
    }
}

/** The answer a swipe gives, stamped on the card as it goes. */
@Composable
private fun Stamp(text: String, color: Color, alpha: Float, rotate: Float, modifier: Modifier) {
    Box(
        modifier
            .graphicsLayer { this.alpha = alpha; rotationZ = rotate }
            .border(2.5.dp, color, RoundedCornerShape(8.dp))
            .padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        Text(text, color = color, fontFamily = JFonts.Display, fontWeight = FontWeight.SemiBold, fontSize = 26.sp, letterSpacing = 0.12.em)
    }
}

/** A round answer button; the recommended one filled and ringed. */
@Composable
private fun RoundAction(icon: ImageVector, label: String, color: Color, size: Dp, recommended: Boolean, onClick: () -> Unit) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Box(
            Modifier
                .size(size)
                .clip(CircleShape)
                .background(color.copy(alpha = if (recommended) 0.22f else 0.08f))
                .border(if (recommended) 2.dp else 1.dp, color.copy(alpha = if (recommended) 0.95f else 0.45f), CircleShape)
                .clickable(onClick = onClick),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = label, tint = color, modifier = Modifier.size(size * 0.46f))
        }
        MonoLabel(label, color = if (recommended) color else JColors.Mute, size = 9.sp, spacing = 0.08f, modifier = Modifier.padding(top = 6.dp))
    }
}

/** The last answer while it has not gone out: Undo puts its card back on top. */
@Composable
private fun UndoBar(training: TrainingStore.Training, sendingNow: Long?) {
    val last = training.outbox.lastOrNull()?.takeIf { it.checkId != sendingNow } ?: return
    Row(Modifier.fillMaxWidth().padding(bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            stringResource(R.string.training_answered, last.text), color = JColors.Said, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        TextButton(onClick = { TrainingStore.undo() }) { Text(stringResource(R.string.training_undo), color = JColors.Ice, fontWeight = FontWeight.Medium) }
    }
}

/** The stack is through: the round's count, and what still waits for the server. */
@Composable
private fun RoundEnd(round: TrainingStore.Round, waiting: Int) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(24.dp)) {
        Text(
            stringResource(if (round.answered > 0) R.string.training_round_done else R.string.training_none_open),
            color = JColors.Ink, fontFamily = JFonts.Display, fontWeight = FontWeight.SemiBold, fontSize = 26.sp,
        )
        if (round.answered > 0) {
            Text(stringResource(R.string.training_round_summary, round.answered, round.agreed), color = JColors.Said, fontSize = 14.sp, modifier = Modifier.padding(top = 8.dp))
        }
        if (waiting > 0) Text(stringResource(R.string.training_waiting_server, waiting), color = JColors.Amber, fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
    }
}

/** The owner's own words for the fact, the recommended ones to start from. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WordsSheet(initial: String, onDismiss: () -> Unit, onSend: (String) -> Unit) {
    var text by remember { mutableStateOf(initial) }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = JColors.Sheet,
        contentColor = JColors.Ink,
        scrimColor = Color(0xA8030509),
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 24.dp).navigationBarsPadding().imePadding()) {
            FieldLabel(stringResource(R.string.training_words_label))
            JTextField(text, { text = it }, stringResource(R.string.training_words_hint), singleLine = false, minLines = 3, maxLines = 8)
            Row(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel), color = JColors.Mute) }
                TextButton(onClick = { onSend(text.trim()) }, enabled = text.isNotBlank()) { Text(stringResource(R.string.send), color
 = JColors.Ice, fontWeight = FontWeight.Medium) }
            }
        }
    }
}
