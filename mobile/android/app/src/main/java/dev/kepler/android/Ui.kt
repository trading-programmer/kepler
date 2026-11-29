package dev.kepler.android

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// The building blocks the three tabs share (the redesign's look: cards on Deep Space, pills, segmented rows).

@Composable
fun CountBadge(n: Int, color: Color = JColors.Amber, onColor: Color = JColors.OnAmber) {
    Box(
        Modifier.defaultMinSize(minWidth = 18.dp, minHeight = 18.dp).clip(CircleShape).background(color).padding(horizontal = 5.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text("$n", color = onColor, fontSize = 11.sp, lineHeight = 13.sp, fontFamily = JFonts.Mono, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
fun IconAction(icon: ImageVector, label: String, onClick: () -> Unit, tint: Color = JColors.Said, enabled: Boolean = true) {
    IconButton(onClick = onClick, enabled = enabled, modifier = Modifier.size(44.dp)) {
        Icon(icon, contentDescription = label, tint = if (enabled) tint else JColors.Dim, modifier = Modifier.size(22.dp))
    }
}

/** A screen's title in the display face, with a line under it. */
@Composable
fun ScreenTitle(title: String, caption: String?, modifier: Modifier = Modifier) {
    Column(modifier) {
        Text(title, color = JColors.Ink, fontFamily = JFonts.Display, fontWeight = FontWeight.SemiBold, fontSize = 30.sp, lineHeight = 33.sp)
        caption?.let { Text(it, color = JColors.Mute, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
    }
}

@Composable
fun SectionLabel(text: String, color: Color = JColors.Mute, count: Int? = null, modifier: Modifier = Modifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        MonoLabel(text, color = color, size = 11.sp, spacing = 0.1f)
        if (count != null) {
            Spacer(Modifier.width(8.dp))
            CountBadge(count, color.copy(alpha = 0.16f), color)
        }
    }
}

/** A session's state: ice and pulsing while it works, amber when it waits for the owner, dim when free. */
@Composable
fun StatusDot(color: Color, pulse: Boolean = false, size: Dp = 7.dp) {
    val alpha = if (pulse) {
        rememberInfiniteTransition(label = "dot").animateFloat(
            initialValue = 1f, targetValue = 0.35f,
            animationSpec = infiniteRepeatable(tween(600), RepeatMode.Reverse), label = "pulse",
        ).value
    } else 1f
    Box(
        Modifier
            .size(size)
            .then(if (color != JColors.Dim) Modifier.shadow(6.dp, CircleShape, ambientColor = color, spotColor = color) else Modifier)
            .clip(CircleShape)
            .background(color.copy(alpha = alpha)),
    )
}

/** A row of equal buttons, one selected (horizon, size). */
@Composable
fun Segmented(options: List<Pair<String, String>>, selected: String?, onSelect: (String) -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, mono: Boolean = false) {
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier.clip(shape).background(JColors.Well).border(1.dp, JColors.Line, shape).padding(3.dp),
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        options.forEach { (value, label) ->
            val on = value == selected
            Box(
                Modifier
                    .weight(1f)
                    .height(40.dp)
                    .clip(RoundedCornerShape(9.dp))
                    .background(if (on) JColors.Ice.copy(alpha = 0.18f) else Color.Transparent)
                    .clickable(enabled = enabled) { onSelect(value) },
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label,
                    color = if (on) JColors.Ink else if (enabled) JColors.Said else JColors.Dim,
                    fontSize = 14.sp,
                    fontWeight = if (on) FontWeight.SemiBold else FontWeight.Medium,
                    fontFamily = if (mono) JFonts.Mono else JFonts.Sans,
                )
            }
        }
    }
}

/** A pill: an epic filter (held: the epic's own dialog), an epic to pick. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun ChipButton(text: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, dashed: Boolean = false, leading: ImageVector? = null, onLongClick: (() -> Unit)? = null) {
    val shape = RoundedCornerShape(18.dp)
    Row(
        modifier
            .height(36.dp)
            .clip(shape)
            .background(if (selected) JColors.Ice.copy(alpha = 0.12f) else Color.Transparent)
            .border(1.dp, if (selected) JColors.Ice.copy(alpha = 0.45f) else if (dashed) JColors.Ice.copy(alpha = 0.22f) else JColors.Edge, shape)
            .combinedClickable(onClick = onClick, onLongClick = onLongClick)
            .padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        leading?.let {
            Icon(it, contentDescription = null, tint = JColors.Said, modifier = Modifier.size(14.dp))
            Spacer(Modifier.width(4.dp))
        }
        Text(text, color = if (selected) JColors.IceHi else JColors.Said, fontSize = 12.sp, fontFamily = JFonts.Mono, fontWeight = FontWeight.Medium, letterSpacing = 0.04.sp)
    }
}

@Composable
fun FieldLabel(text: String, modifier: Modifier = Modifier) {
    MonoLabel(text, color = JColors.Mute, size = 11.sp, spacing = 0.1f, modifier = modifier.padding(bottom = 6.dp))
}

/** The design's text field: a card-coloured box, ice border while it has focus-worthy content. */
@Composable
fun JTextField(
    value: String,
    onChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    singleLine: Boolean = true,
    minLines: Int = 1,
    maxLines: Int = if (singleLine) 1 else 10,
    mono: Boolean = false,
    imeAction: ImeAction = ImeAction.Default,
    onIme: () -> Unit = {},
    maxLength: Int = Int.MAX_VALUE,
    trailing: (@Composable () -> Unit)? = null,
) {
    val shape = RoundedCornerShape(10.dp)
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = 46.dp)
            .clip(shape)
            .background(JColors.Card)
            .border(1.dp, JColors.Edge, shape),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicTextField(
            value = value,
            onValueChange = { onChange(it.take(maxLength)) },
            enabled = enabled,
            textStyle = TextStyle(
                color = if (enabled) JColors.Ink else JColors.Said,
                fontSize = if (mono) 14.sp else 15.sp,
                lineHeight = 22.sp,
                fontFamily = if (mono) JFonts.Mono else JFonts.Sans,
            ),
            cursorBrush = SolidColor(JColors.Ice),
            singleLine = singleLine,
            minLines = minLines,
            maxLines = maxLines,
            keyboardOptions = KeyboardOptions(imeAction = imeAction),
            keyboardActions = KeyboardActions(onSend = { onIme() }, onDone = { onIme() }),
            modifier = Modifier.weight(1f).padding(horizontal = 12.dp, vertical = 11.dp),
            decorationBox = { inner ->
                if (value.isEmpty()) Text(placeholder, color = JColors.Placeholder, fontSize = 15.sp)
                inner()
            },
        )
        trailing?.invoke()
    }
}

@Composable
fun ErrorLine(text: String, modifier: Modifier = Modifier) {
    Text(text, color = JColors.Red, fontSize = 13.sp, lineHeight = 18.sp, modifier = modifier.padding(top = 6.dp))
}

@Composable
fun EmptyLine(text: String, modifier: Modifier = Modifier) {
    Text(text, color = JColors.Mute, fontSize = 14.sp, lineHeight = 20.sp, textAlign = TextAlign.Center, modifier = modifier.fillMaxWidth().padding(24.dp))
}

/** A card: the app's surface with a hairline (the knowledge questions'). */
@Composable
fun CardBox(modifier: Modifier = Modifier, border: Color = JColors.Line, content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(14.dp)
    Column(modifier.fillMaxWidth().clip(shape).background(JColors.Card).border(1.dp, border, shape), content = content)
}
