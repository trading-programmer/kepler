package dev.kepler.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FacesTest {
    private fun kepler(id: String, name: String) = SavedServer(id, "https://$name.example", "t", name)
    private val two = listOf(kepler("b", "Milo"), kepler("a", "Juno"))

    @Test
    fun aKeplerKeepsItsColourWhateverItsPlaceAndCountsWhatCameMeanwhile() {
        val faces = Faces.of(two, mapOf("a" to 2))
        assertEquals(listOf("Milo", "Juno"), faces.map { it.name })
        assertEquals(listOf(0, 2), faces.map { it.news })
        assertEquals(faces.associate { it.id to it.color }, Faces.of(two.reversed()).associate { it.id to it.color })
    }

    @Test
    fun aDoubleTapGoesToTheOneBeforeElseToTheNext() {
        val faces = Faces.of(two + kepler("c", "Nova"))
        assertEquals("c", Faces.other(faces, "b", "c"))
        assertEquals("a", Faces.other(faces, "b", null))
        assertEquals("b", Faces.other(faces, "c", "gone"))
        assertNull(Faces.other(Faces.of(two.take(1)), "b", null))
        assertNull(Faces.other(emptyList(), null, null))
    }

    @Test
    fun theFingerIsOnTheFaceItIsNearestTo() {
        fun at(up: Int) = Faces.at(1000f - up, 1000f, 70f, 64f, 2)
        assertEquals(listOf(null, null, 0, 0, 1, 1, null), listOf(0, 37, 39, 100, 104, 160, 170).map(::at))
    }

    @Test
    fun anotherKeplersPageComesForTheTabAndTheOneBeforeGoesToItsList() {
        // From one Kepler's backlog to the other's, whatever is open there.
        assertEquals(TabMove(follow = false, leave = true, go = true), moveTo("backlog", false, same = false, frontAt = "backlog", detail = false, pageAt = "sessions"))
        assertEquals(TabMove(follow = false, leave = true, go = true), moveTo("teams", false, same = false, frontAt = "teams", detail = true, pageAt = "sessions"))
        // A session opened from the backlog of a guest: the app's tab follows, its chat stays.
        assertEquals(TabMove(follow = true, leave = false, go = false), moveTo("sessions", false, same = false, frontAt = "sessions", detail = true, pageAt = "sessions"))
        // The tab tapped again leaves the detail; back on a tab nothing was changed on, nothing is asked.
        assertEquals(TabMove(follow = false, leave = false, go = true), moveTo("teams", true, same = true, frontAt = "teams", detail = true, pageAt = "teams"))
        assertEquals(TabMove(follow = false, leave = false, go = false), moveTo("teams", false, same = true, frontAt = "teams", detail = false, pageAt = "teams"))
    }

    @Test
    fun aTabIsThereWhereAKeplerHasWhatItShows() {
        val c = OrbitChrome(teams = false, backlog = true)
        assertEquals(listOf("Sessions", "Backlog", "Assistant"), Tab.entries.filter { it.offeredBy(c) }.map { it.name })
    }
}
