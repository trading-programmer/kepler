package dev.kepler.android

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventTimeoutCancellationException
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/** A Kepler as the bar shows it: its name, its colour, how many of its messages came while the app was on another one. */
data class Face(val id: String, val name: String, val color: Color, val news: Int = 0)

object Faces {
    // The shared list's colours (media/keplers.js HUES), by id: a Kepler keeps its colour whichever the app is on.
    private val HUES = listOf(Color(0xFF7CC8FF), Color(0xFFF28FB8), Color(0xFF6FD6D0), Color(0xFFC59CFF), Color(0xFFE6D08A))

    fun of(keplers: List<SavedServer>, news: Map<String, Int> = emptyMap()): List<Face> {
        val ids = keplers.map { it.id }.sorted()
        return keplers.map { Face(it.id, it.label, HUES[ids.indexOf(it.id) % HUES.size], news[it.id] ?: 0) }
    }

    /** Where a double tap goes: to the one before, else to the next in the list; null with only one. */
    fun other(faces: List<Face>, active: String?, before: String?): String? =
        faces.firstOrNull { it.id == before && it.id != active }?.id ?: faces.getOrNull((faces.indexOfFirst { it.id == active } + 1) % faces.size.coerceAtLeast(1))?.id?.takeIf { it != active }

    /**
     * Which of [n] faces a finger at [y] is on, the first one [first] px above the bar's face at [from], each [step] px
     * further up; null below them (still on the bar) and off them.
     */
    fun at(y: Float, from: Float, first: Float, step: Float, n: Int): Int? {
        val up = from - y
        if (up < first - step / 2) return null
        return ((up - first) / step).roundToInt().takeIf { it < n }
    }
}

/** The mascot in a Kepler's colour, round as a profile's picture: the launcher icon's figure, its blue turned to that hue. */
@Composable
fun KeplerFace(color: Color, size: Dp, modifier: Modifier = Modifier) {
    val turned = remember(color) { ColorFilter.colorMatrix(turnedTo(color)) }
    Box(
        modifier.size(size).clip(CircleShape).background(Brush.radialGradient(listOf(lerp(color, Color.Black, .62f), lerp(color, Color.Black, .9f)))),
        contentAlignment = Alignment.Center,
    ) {
        // Its figure fills three quarters of the icon's middle: larger, so the round cuts only the ends of its ring.
        Image(painterResource(R.drawable.ic_launcher_foreground), contentDescription = null, colorFilter = turned, modifier = Modifier.requiredSize(size * 1.28f))
    }
}

private fun hueOf(c: Color) = FloatArray(3).also { android.graphics.Color.colorToHSV(c.toArgb(), it) }[0]

/** The icon's blue turned to [color]'s hue, its brightness kept (the usual luminance weights). */
private fun turnedTo(color: Color): ColorMatrix {
    val a = Math.toRadians((hueOf(color) - hueOf(JColors.Ice)).toDouble())
    val c = cos(a).toFloat()
    val s = sin(a).toFloat()
    return ColorMatrix(
        floatArrayOf(
            .213f + c * .787f - s * .213f, .715f - c * .715f - s * .715f, .072f - c * .072f + s * .928f, 0f, 0f,
            .213f - c * .213f + s * .143f, .715f + c * .285f + s * .140f, .072f - c * .072f - s * .283f, 0f, 0f,
            .213f - c * .213f - s * .787f, .715f - c * .715f + s * .715f, .072f + c * .928f + s * .072f, 0f, 0f,
            0f, 0f, 0f, 1f, 0f,
        ),
    )
}

/**
 * The faces unfolded over the bar's one, the finger still down or not: [bounds] the bar's face in the window, [over] the
 * one the finger is on, [held] the finger down — let go on none of them, they stay for a tap.
 */
class FaceFan {
    var bounds by mutableStateOf(Rect.Zero)
    var open by mutableStateOf(false)
    var over by mutableStateOf<Int?>(null)
}

private val FIRST = 70.dp
private val STEP = 64.dp
private const val DOUBLE_MS = 320L
private const val HOLD_MS = 280L

/**
 * The bar's face: a tap goes to the Kepler tab ([onTap]) at once, a second one right after it to the Kepler before
 * ([onDouble]); held, the others unfold ([fan]), the finger drags to one and lets go ([onChoose]).
 */
fun Modifier.faceGestures(faces: List<Face>, fan: FaceFan, label: String, onTap: () -> Unit, onDouble: () -> Unit, onChoose: (String) -> Unit): Modifier = composed {
    val haptic = LocalHapticFeedback.current
    val now by rememberUpdatedState(faces)
    val tap by rememberUpdatedState(onTap)
    val double by rememberUpdatedState(onDouble)
    val choose by rememberUpdatedState(onChoose)
    onGloballyPositioned { fan.bounds = it.boundsInRoot() }
        .semantics {
            contentDescription = label
            customActions = now.map { f -> CustomAccessibilityAction(f.name) { choose(f.id); true } }
        }
        .pointerInput(Unit) {
            var tapped = 0L
            val first = FIRST.toPx()
            val step = STEP.toPx()
            awaitEachGesture {
                val down = awaitFirstDown()
                val quick = try {
                    withTimeout(HOLD_MS) {
                        var ended: Boolean? = null
                        while (ended == null) { val e = awaitPointerEvent(); if (e.changes.none { it.pressed }) ended = e.changes.none { it.isConsumed } }
                        ended
                    }
                } catch (_: PointerEventTimeoutCancellationException) { null }
                if (quick == false) return@awaitEachGesture // taken away (the system's own gesture): no tap
                if (quick == true || now.size < 2) {
                    if (quick == null) while (awaitPointerEvent().changes.any { it.pressed }) Unit
                    if (now.size > 1 && down.uptimeMillis - tapped < DOUBLE_MS) { tapped = 0; double() } else { tapped = down.uptimeMillis; tap() }
                    return@awaitEachGesture
                }
                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                fan.over = null
                fan.open = true
                while (true) {
                    val e = awaitPointerEvent()
                    val c = e.changes.first()
                    if (!c.pressed) { if (c.isConsumed) { fan.over = null; fan.open = false }; break } // taken away: none is chosen
                    c.consume()
                    val was = fan.over
                    fan.over = Faces.at(fan.bounds.top + c.position.y, fan.bounds.center.y, first, step, now.size)
                    if (fan.over != null && fan.over != was) haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                }
                fan.over?.let { fan.open = false; choose(now[it].id) } // on none: they stay, for a tap
                fan.over = null
            }
        }
}

/** The faces above the bar's one, over the whole app: a tap on one chooses it, beside them closes. */
@Composable
fun FaceFanLayer(faces: List<Face>, active: String?, fan: FaceFan, onChoose: (String) -> Unit) {
    if (!fan.open) return
    val density = LocalDensity.current
    Box(
        Modifier.fillMaxSize()
            .background(Brush.verticalGradient(listOf(Color.Transparent, JColors.Bg.copy(alpha = .92f))))
            .pointerInput(Unit) { detectTapGestures { fan.open = false } },
    ) {
        faces.forEachIndexed { i, f ->
            val on = fan.over == i
            val size by animateDpAsState(if (on) 60.dp else 48.dp, label = "face")
            // The name on the side with room for it: a bar's face sits right, a rail's left.
            val right = fan.bounds.center.x > with(density) { 200.dp.toPx() }
            val y = with(density) { (fan.bounds.center.y - FIRST.toPx() - STEP.toPx() * i).roundToInt() }
            val face = @Composable {
                Box(contentAlignment = Alignment.TopEnd) {
                    KeplerFace(f.color, size, Modifier.shadow(if (on) 18.dp else 0.dp, CircleShape, ambientColor = f.color, spotColor = f.color))
                    if (f.news > 0) CountBadge(f.news)
                }
            }
            val name = @Composable {
                Text(
                    f.name, color = if (on || (fan.over == null && f.id == active)) JColors.Ink else JColors.Mute, fontFamily = JFonts.Sans, fontWeight = FontWeight.SemiBold,
                    fontSize = if (on) 18.sp else 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
            Row(
                Modifier
                    .offset { IntOffset(0, y - 32.dp.roundToPx()) }
                    .height(64.dp)
                    .then(if (right) Modifier.align(Alignment.TopEnd) else Modifier.align(Alignment.TopStart))
                    .padding(horizontal = 20.dp)
                    .clip(CircleShape)
                    .pointerInput(f.id) { detectTapGestures { fan.open = false; onChoose(f.id) } }
                    .padding(horizontal = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (right) { name(); Box(Modifier.width(13.dp)); face() } else { face(); Box(Modifier.width(13.dp)); name() }
            }
        }
    }
}

/** The bar's face itself, ringed in its colour while its tab shows. */
@Composable
fun BarFace(face: Face, selected: Boolean, news: Int) {
    Box(Modifier.size(width = 56.dp, height = 34.dp), contentAlignment = Alignment.Center) {
        Box(
            Modifier.size(34.dp).then(if (selected) Modifier.border(1.6.dp, face.color, CircleShape) else Modifier),
            contentAlignment = Alignment.Center,
        ) { KeplerFace(face.color, 27.dp) }
        if (news > 0) Box(Modifier.align(Alignment.TopEnd)) { CountBadge(news) }
    }
}
