package dev.kepler.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerLinkTest {
    @Test
    fun pairLinkDecodesUrlAndToken() {
        val cfg = ServerLink.parsePairLink("kepler://pair?url=http%3A%2F%2F192.168.1.20%3A8081%2F&token=a%2Bb%3Dc")
        assertEquals(ServerConfig("http://192.168.1.20:8081", "a+b=c"), cfg)
    }

    @Test
    fun pairLinkNeedsBothParts() {
        assertNull(ServerLink.parsePairLink("kepler://pair?url=https%3A%2F%2Fhost"))
        assertNull(ServerLink.parsePairLink("kepler://pair?token=abc"))
        assertNull(ServerLink.parsePairLink("https://pair?url=x&token=y"))
        assertNull(ServerLink.parsePairLink("not a link"))
    }

    @Test
    fun urlIsTrimmedAndChecked() {
        assertEquals(UrlCheck.Ok("https://kepler.example.com"), ServerLink.check("  https://kepler.example.com/ "))
        assertEquals(UrlCheck.Ok("https://example.com/kepler"), ServerLink.check("https://example.com/kepler/"))
        assertEquals(UrlCheck.Bad(UrlProblem.Empty), ServerLink.check("  "))
        assertEquals(UrlCheck.Bad(UrlProblem.Scheme), ServerLink.check("ftp://host"))
        assertEquals(UrlCheck.Bad(UrlProblem.Scheme), ServerLink.check("192.168.1.2:8081"))
    }

    @Test
    fun cleartextOnlyToPrivateHosts() {
        for (ok in listOf("http://192.168.1.20:8081", "http://10.0.0.5", "http://172.20.1.1", "http://127.0.0.1:8081",
            "http://100.101.102.103:8081", "http://localhost:8081", "http://nas:8081", "http://kepler.local",
            "http://box.tail1234.ts.net", "http://[fd7a:115c:a1e0::1]:8081", "http://[::1]")) {
            assertTrue(ok, ServerLink.check(ok) is UrlCheck.Ok)
        }
        for (bad in listOf("http://example.com", "http://8.8.8.8", "http://172.32.0.1", "http://100.128.0.1", "http://[2001:db8::1]")) {
            assertEquals(bad, UrlCheck.Bad(UrlProblem.Cleartext), ServerLink.check(bad))
        }
        assertTrue(ServerLink.check("https://example.com") is UrlCheck.Ok)
    }

    @Test
    fun privateHostRanges() {
        assertTrue(ServerLink.isPrivateHost("169.254.10.1"))
        assertFalse(ServerLink.isPrivateHost("192.169.1.1"))
        assertFalse(ServerLink.isPrivateHost("kepler.example.org"))
    }
}
