package dev.kepler.android

import org.junit.Assert.assertEquals
import org.junit.Test

class TurnsTest {
    private val said = mutableListOf<String>()
    private val turns = Turns<String> { said += it }

    @Test
    fun oneSpeaksAfterTheOtherAndKeepsItsTurnOverItsSentences() {
        turns.ask("work")
        turns.ask("home") // waits
        turns.ask("work") // its next sentence
        assertEquals(listOf("work", "work"), said)
        turns.leave("work")
        assertEquals(listOf("work", "work", "home"), said)
    }

    @Test
    fun whoTookItBackIsNotHeard() {
        turns.ask("work")
        turns.ask("home")
        turns.leave("home")
        turns.leave("work")
        assertEquals(listOf("work"), said)
        assertEquals(null, turns.speaker)
    }

    @Test
    fun hushedNobodyBeginsUntilItIsOver() {
        turns.hush(true)
        turns.ask("home")
        assertEquals(emptyList<String>(), said)
        turns.hush(false)
        assertEquals(listOf("home"), said)
    }

    @Test
    fun aSentenceAskedForWhileHushedComesAfterwards() {
        turns.ask("work")
        turns.hush(true)
        turns.ask("work")
        turns.ask("home")
        assertEquals(listOf("work"), said)
        turns.hush(false)
        assertEquals(listOf("work", "work"), said)
        turns.leave("work")
        assertEquals(listOf("work", "work", "home"), said)
    }
}
