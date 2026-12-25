package dev.kepler.android

import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

// The server's JSON as the app reads it. Every field has a default: a server with less detail (deckDetail "reduced")
// simply leaves the full-detail fields out. Pure JVM code, so the unit tests cover the parsing.

val serverJson = Json { ignoreUnknownKeys = true; isLenient = true; coerceInputValues = true }

/** GET /api/ping */
@Serializable
data class PingInfo(val ok: Boolean = false, val name: String = "", val version: String = "")

/** GET /api/deck/snapshot — the sessions with their open questions, and the knowledge questions to train on. */
@Serializable
data class DeckSnapshot(
    val detail: String = "reduced",
    val at: String? = null,
    val sessions: List<DeckSession> = emptyList(),
    // The open knowledge questions for the Training screen (TrainingStore keeps them for a dead zone).
    val training: List<TrainingCard> = emptyList(),
) {
    val full: Boolean get() = detail == "full"
}

@Serializable
data class DeckSession(
    val id: String = "",
    val repo: String = "",
    val status: String = "idle",
    val card: DeckCard? = null,
)

@Serializable
data class DeckCard(
    val id: String = "",
    val question: String = "",
    val options: List<String> = emptyList(),
    val urgent: Boolean = false,
    val status: String = "",
    val answer: String? = null,
    val result: String? = null,
    /** Whose card it is ("fact" for a fact check); [help] its Help me, where it has one. */
    val kind: String? = null,
    val help: DeckCardHelp? = null,
)

/**
 * A knowledge question on the Training screen, as the deck's fact card has it: [checkId] names it in `answer` and
 * `help`; a [sample] asks whether the server's fact checker was right.
 */
@Serializable
data class TrainingCard(
    val checkId: Long = 0,
    val question: String = "",
    val result: String? = null,
    val options: List<String> = emptyList(),
    val sample: Boolean = false,
    val help: DeckCardHelp? = null,
)

/**
 * Help me on a fact card: idle (the button), running, done (what it recommends and why), failed. [verified]: a source
 * or the fact's form decided it — else it is a lean on what the run could not check, shown as one.
 */
@Serializable
data class DeckCardHelp(
    val state: String = "idle",
    val recommend: String? = null,
    val verified: Boolean = false,
    val text: String? = null,
    val reason: String? = null,
    val source: String? = null,
    val error: String? = null,
)

/** A session's open question as a notification or a call carries it. [target]: the repo that asks. */
@Serializable
data class CallCard(
    val id: String,
    val target: String? = null,
    val question: String = "",
    val options: List<String> = emptyList(),
    val urgent: Boolean = false,
)

/** POST /api/deck/command's answer. */
@Serializable
data class DeckCommandResult(val ok: Boolean = false, val error: String? = null)

/** GET /api/openai/costs: what OpenAI has cost this month; without the server's Admin key only configured = false. */
@Serializable
data class OpenAICosts(val configured: Boolean = false, val month: String = "", val totalUsd: Double = 0.0)

/** One item of GET /api/chat/proactive-since: something the server brought up on its own. */
@Serializable
data class ProactiveItem(
    val ts: String = "",
    val message: String = "",
    val severity: String? = null,
    val route: String? = null,
    val triggerSource: String? = null,
    /** Where the owner ordered the work it reports the end of: "phone" or "pc"; null: it reports no such work. */
    val origin: String? = null,
    /** What a tap on it opens: a plugin's station in the orbit's page ("plugin:<plugin>:<id>"); null: the app. */
    val place: String? = null,
)

/** What the server has this phone do at once (PhoneTasks): [app] is the package it is about. */
@Serializable
data class PhoneTask(val id: String, val kind: String, val app: String = "")

/** The answer to the waiting request: new messages to read, or a task. */
@Serializable
data class Waited(val fresh: Boolean, val task: PhoneTask? = null)

object ServerParse {
    /** The deck snapshot; a body that wraps it as `{ deck: … }` (the shape the old relay stored) is read too. */
    fun deckSnapshot(text: String): DeckSnapshot {
        val obj = serverJson.parseToJsonElement(text).jsonObject
        val deck = obj["deck"] as? JsonObject ?: obj
        return serverJson.decodeFromJsonElement(DeckSnapshot.serializer(), deck)
    }

    fun proactive(text: String): List<ProactiveItem> =
        serverJson.decodeFromString(ListSerializer(ProactiveItem.serializer()), text)

    /** GET /api/chat/proactive-wait: whether there is something new, or something to do. */
    fun waited(text: String): Waited = serverJson.decodeFromString(Waited.serializer(), text)

    /** The watermark after [items]: the newest timestamp among them and [since] (ISO-8601 strings compare in order). */
    fun proactiveWatermark(since: String?, items: List<ProactiveItem>): String? =
        (items.map { it.ts }.filter { it.isNotBlank() } + listOfNotNull(since)).maxOrNull()

    /**
     * The proactive messages meant for the phone: rows the server routed "phone" (the owner away from the PC; the
     * others were spoken or shown there). A row that repeats an open session question is left out — that question
     * gets its own notification with its options (Feeds.cards).
     */
    fun phoneMessages(items: List<ProactiveItem>, openCards: List<CallCard>): List<ProactiveItem> =
        items.filter { item ->
            item.route == "phone" && item.message.isNotBlank() &&
                openCards.none { it.question.isNotBlank() && item.message.contains(it.question) }
        }

    /** The open questions among [sessions], each as a notification carries it. */
    fun openCards(sessions: List<DeckSession>): List<CallCard> = sessions.mapNotNull { s ->
        val c = s.card?.takeIf { it.status == "open" && it.id.isNotBlank() } ?: return@mapNotNull null
        CallCard(c.id, s.repo.takeIf { it.isNotBlank() }, c.question, c.options, c.urgent)
    }
}
