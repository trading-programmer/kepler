package dev.kepler.android

import org.junit.Assert.assertEquals
import org.junit.Test

class ChatLinksTest {
    @Test
    fun aNamedLinkShowsItsNameAndKeepsItsAddress() = assertEquals(
        listOf(TextPart("• "), TextPart("The guide", "https://example.com/a?b=1"), TextPart(", step by step")),
        linkParts("• [The guide](https://example.com/a?b=1), step by step"),
    )

    @Test
    fun anAddressWrittenOutIsALinkWithoutTheSentencesEnd() = assertEquals(
        listOf(TextPart("See "), TextPart("https://example.com/x", "https://example.com/x"), TextPart(". Then go on.")),
        linkParts("See https://example.com/x. Then go on."),
    )

    @Test
    fun textWithoutLinksStaysOnePart() = assertEquals(listOf(TextPart("a [b] (c)")), linkParts("a [b] (c)"))

    @Test
    fun aMessageThatIsNothingButALink() {
        assertEquals(TextPart("The hut", "https://maps.example/x?q=%28a%29"), onlyLink("[The hut](https://maps.example/x?q=%28a%29)"))
        assertEquals(null, onlyLink("The build is done: https://ci.example/1"))
        assertEquals(null, onlyLink("The build is done."))
    }
}
