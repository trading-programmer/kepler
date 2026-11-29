package dev.kepler.android

import android.os.SystemClock
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlin.math.ceil

private const val REVEAL_LEAD_MS = 150L   // reading lags hearing — show each word slightly early
private val LINE_HEIGHT = 23.sp
private val MAX_HEIGHT = 76.dp   // ~3 lines

/**
 * Live subtitles: the sentence the assistant is saying right now (revealed word by
 * word on the playback clock), older sentences above it in dimmer text,
 * clipped to ~3 lines with a fade at the top.
 */
@Composable
fun Subtitles(lines: List<SubtitleLine>, modifier: Modifier = Modifier) {
    // Keep the last lines around so the fade-out still shows them.
    val lastShown = remember { arrayOf(lines) }
    if (lines.isNotEmpty()) lastShown[0] = lines
    val display = lastShown[0]
    val newest = lines.lastOrNull()
    var clock by remember { mutableLongStateOf(SystemClock.uptimeMillis()) }
    LaunchedEffect(newest?.id) {
        val line = newest ?: return@LaunchedEffect
        while (SystemClock.uptimeMillis() < line.startedAt + line.durationMs) {
            clock = SystemClock.uptimeMillis()
            delay(80)
        }
        clock = SystemClock.uptimeMillis()
    }

    AnimatedVisibility(
        visible = lines.isNotEmpty(),
        enter = fadeIn() + slideInVertically { it / 6 },
        exit = fadeOut(),
        modifier = modifier,
    ) {
        val shape = RoundedCornerShape(10.dp)
        var overflow by remember { mutableStateOf(false) }
        val maxPx = with(LocalDensity.current) { MAX_HEIGHT.roundToPx() }
        Box(
            Modifier
                .fillMaxWidth()
                .clip(shape)
                .background(JColors.Panel)
                .border(0.5.dp, JColors.Line, shape)
                .padding(horizontal = 18.dp, vertical = 10.dp)
                .heightIn(max = MAX_HEIGHT)
                .clipToBounds()
                .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
                .drawWithContent {
                    drawContent()
                    if (overflow) {
                        drawRect(
                            Brush.verticalGradient(0f to Color.Transparent, 0.35f to Color.Black),
                            blendMode = BlendMode.DstIn,
                        )
                    }
                },
        ) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .wrapContentHeight(align = Alignment.Bottom, unbounded = true)
                    .onSizeChanged { overflow = it.height > maxPx },
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                display.forEachIndexed { i, line ->
                    val age = display.size - 1 - i
                    if (age == 0) {
                        Text(
                            revealed(line, clock),
                            color = JColors.Ink,
                            fontSize = 16.sp,
                            lineHeight = LINE_HEIGHT,
                            textAlign = TextAlign.Center,
                        )
                    } else {
                        Text(
                            line.text,
                            color = JColors.Said.copy(alpha = if (age == 1) 0.7f else 0.38f),
                            fontSize = 14.sp,
                            lineHeight = 20.sp,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.padding(bottom = 2.dp),
                        )
                    }
                }
            }
        }
    }
}

// Unrevealed words stay in the layout (transparent), so the lines don't re-wrap as words appear.
private fun revealed(line: SubtitleLine, clock: Long) = buildAnnotatedString {
    val words = line.text.split(' ')
    val f = if (line.durationMs <= 0) 1f
    else ((clock - line.startedAt + REVEAL_LEAD_MS).toFloat() / line.durationMs).coerceIn(0f, 1f)
    val shown = ceil(words.size * f).toInt().coerceIn(1, words.size)
    append(words.take(shown).joinToString(" "))
    if (shown < words.size) {
        withStyle(SpanStyle(color = Color.Transparent)) {
            append(" ")
            append(words.drop(shown).joinToString(" "))
        }
    }
}
