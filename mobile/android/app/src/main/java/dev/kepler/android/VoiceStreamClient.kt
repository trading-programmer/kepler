package dev.kepler.android

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File

sealed class VoiceStreamEvent {
    // The answer's id, first in the stream: what a mute (POST /api/voice/mute) names.
    data class Turn(val id: String) : VoiceStreamEvent()
    data class Transcript(val text: String) : VoiceStreamEvent()
    // A sentence the server left unspoken: the answer was muted.
    data class Text(val text: String) : VoiceStreamEvent()
    // `text` is the sentence this MP3 speaks — drives the live subtitles.
    /** A piece of the voice; [text] comes with its first one, [ms]: how long all of it takes, where more pieces follow. */
    data class Audio(val seq: Int, val base64: String, val text: String = "", val ms: Int = 0) : VoiceStreamEvent()
    // A step the assistant takes on the way (a tool and what it works on), as it takes it.
    data class Tool(val name: String, val detail: String) : VoiceStreamEvent()
    // A picture the assistant shows with this answer: [url] is the server's path, loaded with the bearer token.
    data class Picture(val url: String, val caption: String?) : VoiceStreamEvent()
    data class ReplyText(val text: String) : VoiceStreamEvent()
    // Whether the answer waits for the owner's reply now: the microphone opens again (a follow-up).
    data class ExpectsReply(val reply: Boolean) : VoiceStreamEvent()
    object Done : VoiceStreamEvent()
    data class Error(val message: String) : VoiceStreamEvent()
}

/**
 * POST /api/voice/ask-stream: a recorded or typed question, the answer as NDJSON (transcript, one MP3 per sentence,
 * the steps, the reply's text). [chatId]: the owner's conversation ([CHAT_ID], shared with the server's dashboard); a
 * call sends `dashboard:call:<cardId>` (the server's fast path for a session question). Attachments go along as
 * multipart: pictures in "images", other files in "files".
 */
class VoiceStreamClient(private val cfg: ServerConfig) {

    companion object {
        const val CHAT_ID = "dashboard:owner"
        // Where the owner asks: work ordered here is reported here, not aloud at the PC.
        private const val ORIGIN = "phone"
    }

    private val json = Json { ignoreUnknownKeys = true }

    fun stream(audioFile: File, chatId: String = CHAT_ID, attachments: List<Attachment> = emptyList()): Flow<VoiceStreamEvent> = flow {
        val mediaType = if (audioFile.name.endsWith(".wav", true)) "audio/wav" else "audio/mp4"
        val body = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .addFormDataPart(
                "audio",
                audioFile.name,
                audioFile.asRequestBody(mediaType.toMediaType()),
            )
            .addFormDataPart("chatId", chatId)
            .addFormDataPart("origin", ORIGIN)
            .apply { if (direct(chatId)) addFormDataPart("direct", "1") }
            .apply { if (quiet(chatId)) addFormDataPart("quiet", "1") }
            .attach(attachments)
            .build()
        emitAll(execute(body))
    }.flowOn(Dispatchers.IO)

    // Typed question: same endpoint and spoken pipeline, the server skips speech recognition.
    fun streamText(text: String, chatId: String = CHAT_ID, attachments: List<Attachment> = emptyList()): Flow<VoiceStreamEvent> = flow {
        val body = if (attachments.isEmpty()) {
            buildJsonObject {
                put("text", text)
                put("chatId", chatId)
                put("origin", ORIGIN)
                if (direct(chatId)) put("direct", true)
                if (quiet(chatId)) put("quiet", true)
            }.toString().toRequestBody("application/json".toMediaType())
        } else {
            MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart("text", text)
                .addFormDataPart("chatId", chatId)
                .addFormDataPart("origin", ORIGIN)
                .apply { if (direct(chatId)) addFormDataPart("direct", "1") }
                .apply { if (quiet(chatId)) addFormDataPart("quiet", "1") }
                .attach(attachments)
                .build()
        }
        emitAll(execute(body))
    }.flowOn(Dispatchers.IO)

    // The header's switch, for the owner's conversation (a call has its own way on the server).
    private fun direct(chatId: String) = chatId == CHAT_ID && KeplerSession.direct.value
    private fun quiet(chatId: String) = chatId == CHAT_ID && KeplerSession.quiet.value

    private fun MultipartBody.Builder.attach(list: List<Attachment>) = apply {
        for (a in list) addFormDataPart(if (a.isImage) "images" else "files", a.name, a.bytes.toRequestBody(a.mime.toMediaType()))
    }

    private fun execute(body: RequestBody): Flow<VoiceStreamEvent> = flow {
        val req = Server.request(cfg, Server.url(cfg, "/api/voice/ask-stream")).post(body).build()

        Server.streaming.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) {
                emit(VoiceStreamEvent.Error("HTTP ${resp.code}"))
                return@use
            }
            val reader = resp.body?.charStream()?.buffered() ?: run {
                emit(VoiceStreamEvent.Error("empty body"))
                return@use
            }
            reader.useLines { lines ->
                for (line in lines) {
                    if (line.isBlank()) continue
                    val ev = parseEvent(line) ?: continue
                    emit(ev)
                }
            }
        }
    }

    private fun parseEvent(line: String): VoiceStreamEvent? {
        return try {
            val obj = json.parseToJsonElement(line).jsonObject
            when (obj["type"]?.jsonPrimitive?.content) {
                "turn" -> VoiceStreamEvent.Turn(obj["id"]?.jsonPrimitive?.content ?: "")
                "transcript" -> VoiceStreamEvent.Transcript(obj["text"]?.jsonPrimitive?.content ?: "")
                "text" -> VoiceStreamEvent.Text(obj["text"]?.jsonPrimitive?.content ?: "")
                "audio" -> VoiceStreamEvent.Audio(
                    obj["seq"]?.jsonPrimitive?.int ?: 0,
                    obj["base64"]?.jsonPrimitive?.content ?: "",
                    obj["text"]?.jsonPrimitive?.content ?: "",
                    obj["ms"]?.jsonPrimitive?.int ?: 0,
                )
                "tool" -> VoiceStreamEvent.Tool(obj["name"]?.jsonPrimitive?.content ?: "", obj["detail"]?.jsonPrimitive?.content ?: "")
                "picture" -> obj["url"]?.jsonPrimitive?.content?.let { VoiceStreamEvent.Picture(it, obj["caption"]?.jsonPrimitive?.content) }
                "reply_text" -> VoiceStreamEvent.ReplyText(obj["text"]?.jsonPrimitive?.content ?: "")
                "expects_reply" -> VoiceStreamEvent.ExpectsReply(obj["reply"]?.jsonPrimitive?.booleanOrNull == true)
                "done" -> VoiceStreamEvent.Done
                "error" -> VoiceStreamEvent.Error(obj["message"]?.jsonPrimitive?.content ?: "unknown")
                else -> null
            }
        } catch (_: Exception) {
            null
        }
    }
}
