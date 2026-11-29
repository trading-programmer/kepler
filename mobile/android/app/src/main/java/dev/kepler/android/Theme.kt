package dev.kepler.android

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp

/** "Deep Space" — the palette shared with the VS Code extension. */
object JColors {
    val Bg = Color(0xFF070A12)
    val Bg2 = Color(0xFF0A0E18)       // the navigation bar
    val Card = Color(0xFF0D1220)      // cards and fields
    val Sheet = Color(0xFF0F1526)     // bottom sheets
    val Well = Color(0xFF0B1020)      // segmented controls
    val Ice = Color(0xFF7CC8FF)
    val IceHi = Color(0xFF9FD6FF)
    val Amber = Color(0xFFFFB86B)
    val Red = Color(0xFFFF6B6B)
    val Green = Color(0xFF5FD7A0)
    val Ink = Color(0xFFE6EBF2)
    val Said = Color(0xFFAEB8CC)
    val Mute = Color(0xFF8390AB)
    val Dim = Color(0xFF56607A)       // a free session's dot
    val Placeholder = Color(0xFF6F7B95)
    val Line = Color(0x1FC8D7FF)
    val Edge = Color(0x24C8D7FF)      // a card's or field's border
    val Panel = Color(0xB804060E)
    val OnIce = Color(0xFF07121F)     // text on an ice fill
    val OnAmber = Color(0xFF1A1206)
    val OnGreen = Color(0xFF06140D)
}

/** The design's type: IBM Plex Sans for text, JetBrains Mono for the HUD voice and ids, Space Grotesk for titles. */
object JFonts {
    // Variable fonts: one file, a weight per instance.
    @OptIn(ExperimentalTextApi::class)
    private fun weights(res: Int, vararg w: Int) = FontFamily(
        w.map { Font(res, FontWeight(it), variationSettings = FontVariation.Settings(FontVariation.weight(it))) },
    )

    val Sans = weights(R.font.plex_sans, 300, 400, 500, 600)
    val Mono = weights(R.font.jetbrains_mono, 400, 500, 600)
    val Display = weights(R.font.space_grotesk, 500, 600)
}

private val base = Typography()
private fun TextStyle.sans() = copy(fontFamily = JFonts.Sans)

@Composable
fun KeplerTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = JColors.Ice,
            onPrimary = JColors.Bg,
            secondary = JColors.Amber,
            background = JColors.Bg,
            onBackground = JColors.Ink,
            surface = JColors.Bg2,
            onSurface = JColors.Ink,
            surfaceContainer = JColors.Sheet,
            surfaceContainerHigh = JColors.Sheet,
            surfaceContainerLow = JColors.Bg2,
            onSurfaceVariant = JColors.Mute,
            error = JColors.Red,
        ),
        typography = Typography(
            displayLarge = base.displayLarge.sans(), displayMedium = base.displayMedium.sans(), displaySmall = base.displaySmall.sans(),
            headlineLarge = base.headlineLarge.sans(), headlineMedium = base.headlineMedium.sans(), headlineSmall = base.headlineSmall.sans(),
            titleLarge = base.titleLarge.sans(), titleMedium = base.titleMedium.sans(), titleSmall = base.titleSmall.sans(),
            bodyLarge = base.bodyLarge.sans(), bodyMedium = base.bodyMedium.sans(), bodySmall = base.bodySmall.sans(),
            labelLarge = base.labelLarge.sans(), labelMedium = base.labelMedium.sans(), labelSmall = base.labelSmall.sans(),
        ),
        content = content,
    )
}

/** Small uppercase monospace label with wide letter-spacing — the HUD voice. */
@Composable
fun MonoLabel(
    text: String,
    color: Color = JColors.Mute,
    modifier: Modifier = Modifier,
    size: TextUnit = 10.sp,
    spacing: Float = 0.2f,
    align: TextAlign? = null,
) {
    Text(
        text.uppercase(),
        color = color,
        fontFamily = JFonts.Mono,
        fontWeight = FontWeight.Medium,
        fontSize = size,
        letterSpacing = spacing.em,
        textAlign = align,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier,
    )
}
