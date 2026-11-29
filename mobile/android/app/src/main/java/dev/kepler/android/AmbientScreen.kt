package dev.kepler.android

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val CLOCK = DateTimeFormatter.ofPattern("HH:mm")
private val DATE = DateTimeFormatter.ofPattern("EEEE · d MMMM")

/**
 * Charging "desk display": big clock, next meeting, mails that need the owner and
 * the DND state over a dimmed figure. Any tap leaves it. The wake word keeps
 * running underneath; during a conversation the subtitles show here too.
 */
@Composable
fun AmbientOverlay(
    now: Long,
    status: ServerStatus?,
    phoneDnd: Boolean,
    serverDnd: Boolean,
    subtitles: List<SubtitleLine>,
    conversing: Boolean,
    landscape: Boolean,
    onExit: () -> Unit,
) {
    val local = Instant.ofEpochMilli(now).atZone(ZoneId.systemDefault())
    // OLED burn-in: the text block wanders a few dp, one step per minute.
    val step = (now / 60_000L % 8).toInt()
    val drift = Offset(((step % 4) - 1.5f) * 3f, ((step / 4) - 0.5f) * 4f)
    val res = LocalContext.current.resources
    val meeting = MeetingFormat.line(res, status?.nextMeeting, now, withRelative = true)
    val needsYou = status?.needsYou ?: 0

    Box(
        Modifier
            .fillMaxSize()
            .pointerInput(Unit) { detectTapGestures { onExit() } }
            .systemBarsPadding(),
    ) {
        Column(
            Modifier
                .align(if (landscape) Alignment.CenterStart else Alignment.TopCenter)
                .padding(start = if (landscape) 40.dp else 24.dp, end = 24.dp, top = if (landscape) 0.dp else 56.dp)
                .offset(drift.x.dp, drift.y.dp)
                .then(if (landscape) Modifier.fillMaxWidth(0.5f) else Modifier.fillMaxWidth()),
            horizontalAlignment = if (landscape) Alignment.Start else Alignment.CenterHorizontally,
        ) {
            Text(
                local.format(CLOCK),
                style = TextStyle(
                    color = JColors.Ink,
                    fontSize = if (landscape) 104.sp else 96.sp,
                    fontWeight = FontWeight.Thin,
                    letterSpacing = (-0.02).em,
                    shadow = Shadow(JColors.Ice.copy(alpha = 0.35f), Offset.Zero, 28f),
                ),
            )
            MonoLabel(local.format(DATE), color = JColors.Mute, size = 11.sp, spacing = 0.28f)
            Spacer(Modifier.height(28.dp))

            if (meeting != null) {
                Text(
                    meeting,
                    color = JColors.Ink,
                    fontSize = 17.sp,
                    lineHeight = 24.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    textAlign = if (landscape) TextAlign.Start else TextAlign.Center,
                )
                Spacer(Modifier.height(12.dp))
            }
            if (needsYou > 0) {
                Indicator(JColors.Amber, MeetingFormat.needsYou(res, needsYou))
                Spacer(Modifier.height(10.dp))
            }
            if (phoneDnd || serverDnd) {
                val source = stringResource(
                    when {
                        phoneDnd && serverDnd -> R.string.dnd_source_both
                        phoneDnd -> R.string.dnd_source_phone
                        else -> R.string.dnd_source_server
                    },
                )
                DndPill(stringResource(R.string.dnd_pill, source))
            }
        }

        Column(
            Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .padding(bottom = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Subtitles(subtitles, Modifier.padding(horizontal = 20.dp).padding(bottom = 14.dp))
            if (!conversing) MonoLabel(stringResource(R.string.tap_to_exit), color
 = JColors.Mute.copy(alpha = 0.45f), size = 9.sp, spacing = 0.3f)
        }
    }
}

@Composable
private fun Indicator(color: Color, text: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(7.dp).clip(CircleShape).background(color))
        Spacer(Modifier.width(9.dp))
        Text(text, color = color, fontSize = 14.sp)
    }
}

@Composable
fun DndPill(text: String) {
    val shape = RoundedCornerShape(50)
    Row(
        Modifier
            .clip(shape)
            .border(0.5.dp, JColors.Red.copy(alpha = 0.55f), shape)
            .background(JColors.Red.copy(alpha = 0.08f))
            .padding(horizontal = 10.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        Box(Modifier.size(6.dp).clip(CircleShape).background(JColors.Red))
        Spacer(Modifier.width(7.dp))
        MonoLabel(text, color = JColors.Red, size = 9.5.sp, spacing = 0.18f)
    }
}
