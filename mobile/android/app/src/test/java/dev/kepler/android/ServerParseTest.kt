package dev.kepler.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import kotlinx.serialization.json.jsonArray
import org.junit.Test

class ServerParseTest {
    private val deck = """
        {"detail":"full","at":"2026-11-27T10:00:00.000Z",
         "sessions":[
           {"id":"s1","repo":"api","status":"waiting",
            "card":{"id":"c1","question":"Merge it?","options":["Yes","No"],"urgent":true,"status":"open","answer":null}},
           {"id":"s2","repo":"web","status":"idle","card":{"id":"c2","question":"Done?","options":[],"status":"answered"}},
           {"id":"s3","repo":"docs","status":"idle","card":null}
         ],
         "quotas":{},
         "training":[{"checkId":7,"question":"Is it so?","options":["True","False"],"sample":false,"help":null}]}
    """.trimIndent()

    @Test
    fun deckSnapshotParses() {
        val snap = ServerParse.deckSnapshot(deck)
        assertTrue(snap.full)
        assertEquals(3, snap.sessions.size)
        assertEquals(7L, snap.training.single().checkId)
    }

    @Test
    fun wrappedDeckSnapshotParses() {
        val snap = ServerParse.deckSnapshot("""{"instance":"","deck":$deck}""")
        assertEquals(listOf("s1", "s2", "s3"), snap.sessions.map { it.id })
    }

    @Test
    fun onlyOpenCardsAreAnnounced() {
        val cards = ServerParse.openCards(ServerParse.deckSnapshot(deck).sessions)
        assertEquals(listOf(CallCard("c1", "api", "Merge it?", listOf("Yes", "No"), urgent = true)), cards)
    }

    @Test
    fun proactiveFeedAndWatermark() {
        val items = ServerParse.proactive(
            """[{"ts":"2026-11-27T09:00:00.000Z","message":"A","severity":"low","route":"chat"},
                {"ts":"2026-11-27T09:30:00.000Z","message":"B","severity":"high","route":"phone","triggerSource":"operator","origin":"phone","place":"plugin:voice-studio:studio"}]""",
        )
        assertEquals(listOf(null, "phone"), items.map { it.origin })
        assertEquals(listOf(null, "plugin:voice-studio:studio"), items.map { it.place })
        assertEquals(listOf("A", "B"), items.map { it.message })
        assertEquals("2026-11-27T09:30:00.000Z", ServerParse.proactiveWatermark("2026-11-27T08:00:00.000Z", items))
        assertEquals("2026-11-27T08:00:00.000Z", ServerParse.proactiveWatermark("2026-11-27T08:00:00.000Z", emptyList()))
        assertNull(ServerParse.proactiveWatermark(null, emptyList()))
    }

    @Test
    fun onlyPhoneRowsNotifyAndQuestionRepeatsStayOut() {
        val items = listOf(
            ProactiveItem("t1", "Spoken at the PC", route = "voice"),
            ProactiveItem("t2", "PR #4 is ready for review", route = "phone"),
            ProactiveItem("t3", "api asks: Merge it?\n1) Yes\n2) No", route = "phone"),
            ProactiveItem("t4", "Muted", route = "chat"),
        )
        val open = ServerParse.openCards(ServerParse.deckSnapshot(deck).sessions)
        assertEquals(listOf("PR #4 is ready for review"), ServerParse.phoneMessages(items, open).map { it.message })
        assertEquals(2, ServerParse.phoneMessages(items, emptyList()).size)
    }

    @Test
    fun historyPicturesParse() {
        val list = serverJson.parseToJsonElement(
            """[{"url":"/api/chat/pictures/a.png","caption":"Chart"},{"url":"/api/chat/pictures/b.jpg","caption":" "},{"caption":"no url"}]""",
        ).jsonArray
        assertEquals(
            listOf(ChatPicture("/api/chat/pictures/a.png", "Chart"), ChatPicture("/api/chat/pictures/b.jpg", null)),
            ChatPicture.fromJson(list),
        )
    }

    @Test
    fun theWaitEndsWithMessagesNothingOrATask() {
        assertEquals(Waited(fresh = true), ServerParse.waited("""{"fresh":true}"""))
        assertEquals(Waited(fresh = false), ServerParse.waited("""{"fresh":false}"""))
        assertEquals(
            Waited(fresh = false, task = PhoneTask("t1", "play", "com.example.music")),
            ServerParse.waited("""{"fresh":false,"task":{"id":"t1","kind":"play","app":"com.example.music"}}"""),
        )
    }
}
