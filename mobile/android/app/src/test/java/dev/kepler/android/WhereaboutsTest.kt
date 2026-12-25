package dev.kepler.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Instant

class WhereaboutsTest {
    private val at = Instant.parse("2026-12-25T18:00:00Z")
    private fun word(share: Share, home: Boolean?) = Whereabouts.word(share, at, home, 50.94131, 6.95812, 24f, "Domkloster 4, Köln")

    @Test
    fun homeOnlyWhereThePlaceIsKnownWellEnough() {
        assertEquals(true, Whereabouts.atHome(40f, 20f))
        assertEquals(true, Whereabouts.atHome(220f, 90f))
        assertEquals(false, Whereabouts.atHome(2000f, 90f))
        assertNull(Whereabouts.atHome(900f, 1500f))
        assertNull("so vague a place tells nothing", Whereabouts.atHome(100f, 2000f))
        assertEquals(false, Whereabouts.atHome(9000f, 2000f))
    }

    @Test
    fun eachKeplerIsToldNoMoreThanItMayKnow() {
        assertNull(word(Share.Off, true))
        assertEquals(setOf("at", "home"), word(Share.Home, false)!!.keys)
        assertNull("not known: the last word stands", word(Share.Home, null))
        assertEquals(setOf("at", "home", "lat", "lon", "accuracy", "place"), word(Share.Exact, true)!!.keys)
    }

    @Test
    fun aKeplerPairedBeforeMayKnowNothing() {
        val old = serverJson.decodeFromString(SavedServer.serializer(), """{"id":"a","url":"http://x","token":"t"}""")
        assertEquals(Share.Off, old.share)
        assertEquals(Share.Exact, serverJson.decodeFromString(SavedServer.serializer(), serverJson.encodeToString(SavedServer.serializer(), old.copy(share = Share.Exact))).share)
    }
}
