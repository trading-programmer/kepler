package dev.kepler.android

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** A piece of an answer as Markdown lays it out. */
sealed interface Block {
    data class Paragraph(val text: String) : Block
    data class Heading(val text: String) : Block
    /** [mark]: the bullet or its number; [depth]: how far in, 0 the outermost. */
    data class Item(val mark: String, val text: String, val depth: Int) : Block
    data class Quote(val text: String) : Block
    data class Code(val text: String) : Block
    data class Table(val head: List<String>, val rows: List<List<String>>) : Block
    data object Rule : Block
}

/** A stretch of a line: how it is written, and where it goes when it is a link. */
data class Span(val text: String, val bold: Boolean = false, val italic: Boolean = false, val code: Boolean = false, val url: String? = null)

private val RULE = Regex("^\\s{0,3}([-*_])(?:\\s*\\1){2,}\\s*$")
private val HEADING = Regex("^\\s{0,3}#{1,6}\\s+(.*?)\\s*#*$")
private val ITEM = Regex("^(\\s*)([-*+•]|\\d{1,3}[.)])\\s+(.*)$")
private val FENCE = Regex("^\\s*(```+|~~~+).*$")
private val QUOTE = Regex("^\\s{0,3}>\\s?(.*)$")
private val TABLE_LINE = Regex("^\\s*\\|?\\s*:?-+:?\\s*(\\|\\s*:?-+:?\\s*)*\\|?\\s*$")

private fun tableLine(s: String) = s.contains('|') && TABLE_LINE.matches(s)

/** The cells of a table's row; a bar behind a backslash, or inside code, is no border. */
fun cells(row: String): List<String> {
    val out = mutableListOf(StringBuilder())
    var code = false
    val s = row.trim().removePrefix("|")
    var i = 0
    while (i < s.length) {
        val c = s[i]
        when {
            c == '\\' && i + 1 < s.length && s[i + 1] == '|' -> { out.last().append('|'); i++ }
            c == '|' && !code -> out += StringBuilder()
            else -> { if (c == '`') code = !code; out.last().append(c) }
        }
        i++
    }
    if (out.size > 1 && out.last().isBlank()) out.removeAt(out.lastIndex) // the bar at the end
    return out.map { it.toString().trim() }
}

/** An answer in its pieces, in their order. What is no Markdown stays the paragraph it is, line breaks and all. */
fun blocks(s: String): List<Block> {
    val out = mutableListOf<Block>()
    val para = mutableListOf<String>()
    fun close() {
        if (para.isNotEmpty()) out += Block.Paragraph(para.joinToString("\n").trim())
        para.clear()
    }
    val lines = s.trim().replace("\r\n", "\n").split('\n')
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        val fence = FENCE.find(line)
        val heading = HEADING.find(line)
        val item = ITEM.find(line)
        val quote = QUOTE.find(line)
        when {
            fence != null -> {
                close()
                val end = fence.groupValues[1]
                val code = mutableListOf<String>()
                while (++i < lines.size && !lines[i].trim().startsWith(end)) code += lines[i]
                out += Block.Code(code.joinToString("\n"))
            }
            line.isBlank() -> close()
            line.contains('|') && i + 1 < lines.size && tableLine(lines[i + 1]) && cells(line).size == cells(lines[i + 1]).size -> {
                close()
                val head = cells(line)
                val rows = mutableListOf<List<String>>()
                i++
                while (i + 1 < lines.size && lines[i + 1].contains('|') && lines[i + 1].isNotBlank()) rows += cells(lines[++i]).let { c -> List(head.size) { c.getOrElse(it) { "" } } }
                out += Block.Table(head, rows)
            }
            RULE.matches(line) -> { close(); out += Block.Rule }
            heading != null -> { close(); out += Block.Heading(heading.groupValues[1]) }
            item != null -> {
                close()
                val (space, mark, text) = item.destructured
                out += Block.Item(if (mark[0].isDigit()) mark else "•", text, (space.replace("\t", "    ").length / 2).coerceAtMost(3))
            }
            quote != null -> { close(); out += Block.Quote(quote.groupValues[1]) }
            // A line further in goes on with the item above it.
            line.startsWith("  ") && para.isEmpty() && out.lastOrNull() is Block.Item && lines.getOrNull(i - 1)?.isNotBlank() == true ->
                out[out.lastIndex] = (out.last() as Block.Item).let { it.copy(text = "${it.text} ${line.trim()}") }
            else -> para += line
        }
        i++
    }
    close()
    return out
}

private val MARKS = Regex("`([^`\n]+)`|\\*\\*(?=\\S)(.+?)(?<=\\S)\\*\\*|(?<![\\w/])__(?=\\S)(.+?)(?<=\\S)__(?![\\w/]|\\.\\w)|(?<![*\\w])\\*(?=[^\\s*])([^*\n]+?)(?<=\\S)\\*(?![*\\w])")

/** A line's stretches: code, bold, italic, links. A mark without its other half stays as it is written. */
fun spans(s: String, bold: Boolean = false, italic: Boolean = false): List<Span> {
    val out = mutableListOf<Span>()
    fun plain(t: String) { for (p in linkParts(t)) out += Span(p.text, bold = bold, italic = italic, url = p.url) }
    var at = 0
    var from = 0
    // A mark inside a link is none: an address may hold an underscore or a star.
    val links = LINK.findAll(s).map { it.range }.toList()
    while (true) {
        val m = MARKS.find(s, from) ?: break
        val inside = links.firstOrNull { m.range.first > it.first && m.range.first <= it.last }
        if (inside != null) { from = inside.last + 1; continue }
        if (m.range.first > at) plain(s.substring(at, m.range.first))
        val g = m.groups
        when {
            g[1] != null -> out += Span(g[1]!!.value, bold = bold, italic = italic, code = true)
            g[2] != null -> out += spans(g[2]!!.value, bold = true, italic = italic)
            g[3] != null -> out += spans(g[3]!!.value, bold = true, italic = italic)
            else -> out += spans(g[4]!!.value, bold = bold, italic = true)
        }
        at = m.range.last + 1
        from = at
    }
    if (at < s.length) plain(s.substring(at))
    return out
}

/** An answer without its marks, for where only plain text goes: a notification, the call's screen. */
fun readable(s: String): String {
    fun line(t: String) = spans(t).joinToString("") { it.text }
    return blocks(s).mapNotNull { b ->
        when (b) {
            is Block.Paragraph -> line(b.text)
            is Block.Heading -> line(b.text)
            is Block.Item -> "  ".repeat(b.depth) + "${b.mark} ${line(b.text)}"
            is Block.Quote -> line(b.text)
            is Block.Code -> b.text
            is Block.Table -> b.rows.joinToString("\n") { r -> r.filter { it.isNotEmpty() }.joinToString(" · ", transform = ::line) }
            Block.Rule -> null
        }
    }.joinToString("\n").trim()
}

private fun written(s: String): AnnotatedString = buildAnnotatedString {
    val link = TextLinkStyles(SpanStyle(color = JColors.Ice, textDecoration = TextDecoration.Underline))
    for (p in spans(s)) {
        val style = SpanStyle(
            fontWeight = if (p.bold) FontWeight.SemiBold else null, fontStyle = if (p.italic) FontStyle.Italic else null,
            fontFamily = if (p.code) JFonts.Mono else null, fontSize = if (p.code) 13.sp else TextUnit.Unspecified,
            color = if (p.code) JColors.IceHi else Color.Unspecified,
        )
        withStyle(style) { if (p.url == null) append(p.text) else withLink(LinkAnnotation.Url(p.url, link)) { append(p.text) } }
    }
}

/** An answer as it is meant to be read: its paragraphs, lists, tables and code, its links to tap. */
@Composable
fun Answer(text: String) {
    val pieces = remember(text) { blocks(text) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        pieces.forEach { b ->
            when (b) {
                is Block.Paragraph -> Words(b.text)
                is Block.Heading -> Text(written(b.text), color = JColors.Ink, fontFamily = JFonts.Display, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, lineHeight = 22.sp)
                is Block.Item -> Row(Modifier.padding(start = (b.depth * 14).dp)) {
                    Text(b.mark, color = JColors.Ice, fontSize = 15.sp, lineHeight = 22.sp, modifier = Modifier.width(if (b.mark == "•") 14.dp else 24.dp))
                    Words(b.text)
                }
                is Block.Quote -> Words(b.text, JColors.Said)
                is Block.Code -> Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(JColors.Well).horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 9.dp)) {
                    Text(b.text, color = JColors.Said, fontFamily = JFonts.Mono, fontSize = 12.5.sp, lineHeight = 18.sp, softWrap = false)
                }
                is Block.Table -> Table(b)
                Block.Rule -> Line(Modifier.padding(vertical = 4.dp))
            }
        }
    }
}

@Composable
private fun Words(s: String, color: Color = JColors.Ink) = Text(written(s), color = color, fontSize = 15.sp, lineHeight = 22.sp)

@Composable
private fun Line(modifier: Modifier = Modifier) = Box(modifier.fillMaxWidth().height(1.dp).background(JColors.Edge))

private const val FITS = 3 // so many columns stand beside each other on a phone; more are moved sideways

/** Each column as wide as its longest cell asks for, within reason: a long one breaks instead of pushing the others out. */
fun columnShares(t: Block.Table): List<Float> = t.head.indices.map { c ->
    (t.rows.map { it[c] } + t.head[c]).maxOf { cell -> spans(cell).sumOf { it.text.length } }.coerceIn(5, 26).toFloat()
}

@Composable
private fun Table(t: Block.Table) {
    val shares = remember(t) { columnShares(t) }
    val wide = shares.size > FITS
    Column(if (wide) Modifier.horizontalScroll(rememberScrollState()) else Modifier.fillMaxWidth()) {
        val lined = if (wide) Modifier.width((shares.sum() * 7.6f + shares.size * 12f).dp) else Modifier.fillMaxWidth()
        (listOf(t.head).filter { h -> h.any { it.isNotEmpty() } } + t.rows).forEachIndexed { i, row ->
            val head = i == 0 && t.head.any { it.isNotEmpty() }
            if (i > 0) Box(lined.height(1.dp).background(JColors.Line))
            Row(lined.padding(vertical = 7.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                row.forEachIndexed { c, cell ->
                    Text(
                        written(cell), color = if (head) JColors.Mute else JColors.Ink, fontSize = if (head) 12.5.sp else 14.sp, lineHeight = 20.sp,
                        modifier = if (wide) Modifier.width((shares[c] * 7.6f).dp) else Modifier.weight(shares[c]),
                    )
                }
            }
        }
    }
}
