package dev.kepler.android

import org.junit.Assert.assertEquals
import org.junit.Test

class SavedServerTest {
    @Test
    fun aKeplerIsLabelledByItsAssistantElseItsHost() {
        assertEquals("Nova", SavedServer("a", "http://192.168.1.20:8081", "t", name = "Nova").label)
        assertEquals("kepler.example.ts.net", SavedServer("b", "https://kepler.example.ts.net/", "t").label)
        assertEquals("192.168.1.20", SavedServer("c", "http://192.168.1.20:8081", "t").label)
    }

    @Test
    fun itsConfigIsItsAddressAndToken() {
        assertEquals(ServerConfig("https://k.example", "tok"), SavedServer("a", "https://k.example", "tok", "Kepler").config)
    }
}
