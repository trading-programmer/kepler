package dev.kepler.android

import org.junit.Assert.assertEquals
import org.junit.Test

class MarkdownTest {
    @Test
    fun aSpokenPartARuleAndATable() = assertEquals(
        listOf(
            Block.Paragraph("Eleven downloads so far."), Block.Rule, Block.Paragraph("**GitHub**, since November"),
            Block.Table(listOf("What", "Number"), listOf(listOf("App", "11"), listOf("Stars / forks", "5 / 0"))),
            Block.Paragraph("That is all."),
        ),
        blocks("Eleven downloads so far.\n\n---\n\n**GitHub**, since November\n\n| What | Number |\n|---|---|\n| App | 11 |\n| Stars / forks | 5 / 0 |\n\nThat is all."),
    )

    @Test
    fun aRowTooShortOrTooLongKeepsTheColumns() = assertEquals(
        listOf(Block.Table(listOf("a", "b"), listOf(listOf("1", ""), listOf("2", "3")))),
        blocks("a | b\n--- | :---:\n1 |\n2 | 3 | 4"),
    )

    @Test
    fun aBarInCodeOrBehindABackslashIsNoBorder() = assertEquals(listOf("`a | b`", "c | d", "e"), cells("| `a | b` | c \\| d | e |"))

    @Test
    fun linesWithBarsAloneAreNoTable() = assertEquals(listOf(Block.Paragraph("yes | no\nmaybe")), blocks("yes | no\nmaybe"))

    @Test
    fun listsKeepTheirMarksAndDepth() = assertEquals(
        listOf(Block.Item("•", "one goes on", 0), Block.Item("•", "in it", 1), Block.Item("2.", "two", 0), Block.Heading("Then"), Block.Quote("said")),
        blocks("- one\n  goes on\n  * in it\n2. two\n## Then\n> said"),
    )

    @Test
    fun codeIsLeftAsItIs() = assertEquals(
        listOf(Block.Paragraph("Run"), Block.Code("| a |\n\n- b"), Block.Paragraph("then go on")),
        blocks("Run\n```sh\n| a |\n\n- b\n```\nthen go on"),
    )

    @Test
    fun paragraphsKeepTheirLines() = assertEquals(listOf(Block.Paragraph("one\ntwo"), Block.Paragraph("three")), blocks("one\ntwo\n\nthree\n"))

    @Test
    fun marksInALine() = assertEquals(
        listOf(Span("All "), Span("42 tests", bold = true), Span(" pass, "), Span("npm test", code = true), Span(" was "), Span("quick", italic = true), Span(".")),
        spans("All **42 tests** pass, `npm test` was *quick*."),
    )

    @Test
    fun whatOnlyLooksLikeAMarkStays() {
        for (s in listOf("2 * 3 * 4", "snake_case_name and __init__.py", "a ** b", "*open", "5 stars*")) assertEquals(s, spans(s).joinToString("") { it.text })
        assertEquals(listOf(Span("x "), Span("https://a.example/b_c_*d*/e", url = "https://a.example/b_c_*d*/e")), spans("x https://a.example/b_c_*d*/e"))
        assertEquals(listOf(Span("The guide", bold = true, url = "https://a.example")), spans("**[The guide](https://a.example)**"))
    }

    @Test
    fun aNotificationHasNoMarks() = assertEquals(
        "Done.\nApp · 11\n• see The guide\n1. bold",
        readable("**Done.**\n\n---\n| What | Number |\n|---|---|\n| App | `11` |\n\n- see [The guide](https://a.example)\n1. __bold__"),
    )

    @Test
    fun aLongCellDoesNotPushTheOthersOut() = assertEquals(listOf(5f, 26f), columnShares(Block.Table(listOf("a", "b"), listOf(listOf("1", "x".repeat(80))))))
}
