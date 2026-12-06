package dev.kepler.android

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import java.io.IOException

/** A picture the assistant showed in the conversation: [url] is the server's path (GET /api/chat/pictures/<name>). */
data class ChatPicture(val url: String, val caption: String? = null) {
    companion object {
        /** The `pictures` of a history entry: [{ url, caption? }]. */
        fun fromJson(list: JsonArray): List<ChatPicture> = list.mapNotNull { el ->
            val o = el as? JsonObject ?: return@mapNotNull null
            val url = (o["url"] as? JsonPrimitive)?.contentOrNull ?: return@mapNotNull null
            ChatPicture(url, (o["caption"] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() })
        }
    }
}

/**
 * The assistant's pictures, loaded from the server with the bearer token (Server.bytes) and decoded no larger than
 * needed: a thumbnail for the bubble, a screen-sized one for the full view. Decoded pictures are kept a while in memory.
 */
object ChatPictures {
    const val THUMB_EDGE = 480
    const val FULL_EDGE = 2048

    private val cache = object : LruCache<String, Bitmap>(32 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }

    suspend fun load(ctx: Context, picture: ChatPicture, edge: Int): Bitmap {
        val key = "${picture.url}@$edge"
        cache.get(key)?.let { return it }
        // Only the server's own paths: the bearer token goes nowhere else.
        require(picture.url.startsWith("/api/chat/pictures/")) { "not a conversation picture: ${picture.url}" }
        val bytes = Server.bytes(Server.config(ctx), picture.url)
        val bmp = withContext(Dispatchers.Default) { decode(bytes, edge) }
        cache.put(key, bmp)
        return bmp
    }

    private fun decode(bytes: ByteArray, edge: Int): Bitmap {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw IOException("the picture cannot be read here")
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= edge) sample *= 2
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: throw IOException("the picture cannot be read here")
    }
}
