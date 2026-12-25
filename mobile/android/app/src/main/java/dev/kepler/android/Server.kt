package dev.kepler.android

import android.content.Context
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit

/** The server answered, but not with 2xx. A network failure is an IOException instead. */
class ServerHttpException(val code: Int, val body: String) : Exception("HTTP $code${if (body.isBlank()) "" else ": ${body.take(160)}"}")

/** The mascot's look from the server: [name] "base" is the sprite the app bundles. */
class MascotSprite(val name: String, val type: String, val bytes: ByteArray)

/** No server set up yet (the setup screen shows). */
class NoServerException : IllegalStateException("no server configured")

/**
 * HTTP to the user's Kepler server: every request carries `Authorization: Bearer <token>`. One connection pool for
 * the whole app; the voice streams get long read timeouts, everything else a short call timeout.
 */
object Server {
    private val base = OkHttpClient.Builder().connectTimeout(10, TimeUnit.SECONDS).build()
    private val quick: OkHttpClient = base.newBuilder().callTimeout(15, TimeUnit.SECONDS).build()
    val streaming: OkHttpClient = base.newBuilder()
        .readTimeout(180, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()
    // Longer than the server holds the request (4 minutes, GET /api/chat/proactive-wait).
    private val waiting: OkHttpClient = base.newBuilder().readTimeout(5, TimeUnit.MINUTES).build()
    private val jsonType = "application/json".toMediaType()

    /** The active server, or the one with [id]; throws [NoServerException] when there is none. */
    suspend fun config(ctx: Context, id: String? = null): ServerConfig =
        (if (id == null) Settings.server(ctx).first() else Settings.serverOf(ctx, id)?.config) ?: throw NoServerException()

    fun url(cfg: ServerConfig, path: String, query: Map<String, String> = emptyMap()): HttpUrl =
        "${cfg.url}$path".toHttpUrl().newBuilder().apply { query.forEach { (k, v) -> addQueryParameter(k, v) } }.build()

    fun request(cfg: ServerConfig, url: HttpUrl): Request.Builder =
        Request.Builder().url(url).header("Authorization", "Bearer ${cfg.token}")

    suspend fun get(cfg: ServerConfig, path: String, query: Map<String, String> = emptyMap()): String =
        call(request(cfg, url(cfg, path, query)).get().build())

    suspend fun post(cfg: ServerConfig, path: String, body: JsonObject): String =
        call(request(cfg, url(cfg, path)).post(body.toString().toRequestBody(jsonType)).build())

    suspend fun delete(cfg: ServerConfig, path: String): String =
        call(request(cfg, url(cfg, path)).delete().build())

    /** Waits until the server has a message for the phone after [since], a task for it ([about]: PhoneTasks.about), or the wait is over; cancelling ends the request. */
    suspend fun awaitMessage(cfg: ServerConfig, since: String, about: Map<String, String>): Waited = suspendCancellableCoroutine { cont ->
        val call = waiting.newCall(request(cfg, url(cfg, "/api/chat/proactive-wait", mapOf("since" to since) + about)).get().build())
        cont.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                cont.resumeWith(Result.failure(e))
            }

            override fun onResponse(call: Call, response: Response) {
                cont.resumeWith(runCatching {
                    response.use { resp ->
                        val text = resp.body?.string().orEmpty()
                        if (!resp.isSuccessful) throw ServerHttpException(resp.code, text)
                        ServerParse.waited(text)
                    }
                })
            }
        })
    }

    /** A file the server serves (a picture in the conversation): the bytes, on the streaming client's longer timeouts. */
    suspend fun bytes(cfg: ServerConfig, path: String): ByteArray = withContext(Dispatchers.IO) {
        streaming.newCall(request(cfg, url(cfg, path)).get().build()).execute().use { resp ->
            if (!resp.isSuccessful) throw ServerHttpException(resp.code, resp.body?.string().orEmpty())
            resp.body?.bytes() ?: throw ServerHttpException(resp.code, "empty body")
        }
    }

    /** [text] in the assistant's voice (POST /api/speak): the audio's bytes, on the streaming client's longer timeouts. */
    suspend fun speech(cfg: ServerConfig, text: String): ByteArray = withContext(Dispatchers.IO) {
        val body = buildJsonObject { put("text", text) }.toString().toRequestBody(jsonType)
        streaming.newCall(request(cfg, url(cfg, "/api/speak")).post(body).build()).execute().use { resp ->
            val answer = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) throw ServerHttpException(resp.code, answer)
            val audio = serverJson.parseToJsonElement(answer).jsonObject["audio"]?.jsonPrimitive?.content
                ?: throw ServerHttpException(resp.code, "no audio")
            Base64.decode(audio, Base64.DEFAULT)
        }
    }

    /** The mascot's look as the figure draws it (GET /api/mascot/sprite): null while it is still [have], else its name
     *  ("base": the bundled sprite), its content type and its bytes. */
    suspend fun mascotSprite(cfg: ServerConfig, have: String): MascotSprite? = withContext(Dispatchers.IO) {
        streaming.newCall(request(cfg, url(cfg, "/api/mascot/sprite")).header("If-None-Match", "\"$have\"").get().build()).execute().use { resp ->
            if (resp.code == 304) return@use null
            if (!resp.isSuccessful) throw ServerHttpException(resp.code, resp.body?.string().orEmpty())
            val name = resp.header("X-Kepler-Mascot") ?: throw ServerHttpException(resp.code, "no X-Kepler-Mascot header")
            val type = resp.header("Content-Type")?.substringBefore(';')?.trim() ?: throw ServerHttpException(resp.code, "no Content-Type")
            MascotSprite(name, type, resp.body?.bytes() ?: throw ServerHttpException(resp.code, "empty body"))
        }
    }

    /** "Test connection": the server's name and version, or the failure as an exception. */
    suspend fun ping(cfg: ServerConfig): PingInfo {
        val info = serverJson.decodeFromString(PingInfo.serializer(), get(cfg, "/api/ping"))
        check(info.ok) { "the server answered without ok" }
        return info
    }

    private suspend fun call(req: Request): String = withContext(Dispatchers.IO) {
        quick.newCall(req).execute().use { resp ->
            val text = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) throw ServerHttpException(resp.code, text)
            text
        }
    }
}
