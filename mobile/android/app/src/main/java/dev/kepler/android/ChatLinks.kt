package dev.kepler.android

/** A stretch of an answer: plain text, or what a link shows and where it goes. */
data class TextPart(val text: String, val url: String? = null)

internal val LINK = Regex("\\[([^\\]]+)]\\((https?://[^\\s)]+)\\)|https?://[^\\s<>\"]+")
private const val AFTER_A_LINK = ".,;:!?)]}*_'„“”»" // a sentence's, not the address's

/** The links in an answer, Markdown's [text](address) and addresses written out, between the text around them. */
fun linkParts(s: String): List<TextPart> {
    val parts = mutableListOf<TextPart>()
    var at = 0
    for (m in LINK.findAll(s)) {
        val named = m.groups[2]?.value
        val shown = if (named != null) m.groupValues[1] else m.value.trimEnd { it in AFTER_A_LINK }
        if (m.range.first > at) parts += TextPart(s.substring(at, m.range.first))
        parts += TextPart(shown, named ?: shown)
        at = if (named != null) m.range.last + 1 else m.range.first + shown.length
    }
    if (at < s.length) parts += TextPart(s.substring(at))
    return parts
}

/** The link a message is nothing but, or null: its notification opens it. */
fun onlyLink(s: String): TextPart? = linkParts(s.trim()).singleOrNull()?.takeIf { it.url != null }
