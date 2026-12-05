package dev.kepler.android

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.getAndUpdate
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.roundToInt

/** Something sent along with a message: a picture (made small, as JPEG) or any file as it is. */
class Attachment(
    val id: Long,
    val name: String,
    val mime: String,
    val bytes: ByteArray,
    /** A picture's preview; null for a file. A picture goes to the model as a picture, the rest as a file. */
    val thumb: Bitmap?,
) {
    val isImage: Boolean get() = thumb != null

    /** What the conversation keeps of it once sent: the name and the preview, not the bytes. */
    fun sent() = Sent(name, thumb)
}

/** An attachment as the conversation shows it. */
data class Sent(val name: String, val thumb: Bitmap?)

/**
 * What the next message takes along, and its draft — filled by the composer's + (camera, photos, files) and by other
 * apps' "Share". The items are read when they arrive: a share's read permission ends with the activity that got it.
 */
object Composer {
    const val MAX = 6
    const val MAX_MB = 20
    // Claude works on pictures of about this long edge; more only costs the upload.
    private const val LONG_EDGE = 1600
    private const val THUMB_EDGE = 320
    private val seq = AtomicLong(0)
    private val picture = Regex("^image/(jpeg|png|webp|heic|heif|bmp)$", RegexOption.IGNORE_CASE)

    private val _pending = MutableStateFlow<List<Attachment>>(emptyList())
    val pending: StateFlow<List<Attachment>> = _pending.asStateFlow()
    val draft = MutableStateFlow("")

    suspend fun add(ctx: Context, uris: List<Uri>) {
        for (uri in uris) {
            check(_pending.value.size < MAX) { ctx.getString(R.string.attachment_limit, MAX) }
            val a = withContext(Dispatchers.IO) { read(ctx, uri) }
            _pending.update { it + a }
        }
    }

    fun remove(id: Long) = _pending.update { list -> list.filterNot { it.id == id } }

    /** Hands what is pending to the message going out; the composer is empty again. */
    fun take(): List<Attachment> = _pending.getAndUpdate { emptyList() }

    /** Where the camera app writes the next photo: the app's cache, shared through its FileProvider. */
    fun cameraUri(ctx: Context): Uri {
        val dir = File(ctx.cacheDir, "camera")
        // Photos taken before were read into the composer when they came back.
        dir.listFiles()?.forEach { it.delete() }
        dir.mkdirs()
        return FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", File(dir, "photo-${System.currentTimeMillis()}.jpg"))
    }

    private fun read(ctx: Context, uri: Uri): Attachment {
        val cr = ctx.contentResolver
        val mime = cr.getType(uri) ?: "application/octet-stream"
        val name = cr.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        } ?: uri.lastPathSegment?.substringAfterLast('/') ?: "file"
        if (picture.matches(mime)) {
            val bmp = decode(ctx, uri)
            val jpeg = ByteArrayOutputStream().also { bmp.compress(Bitmap.CompressFormat.JPEG, 88, it) }.toByteArray()
            return Attachment(seq.incrementAndGet(), name.substringBeforeLast('.') + ".jpg", "image/jpeg", jpeg, scaled(bmp, THUMB_EDGE))
        }
        val bytes = cr.openInputStream(uri)?.use { readCapped(ctx, it, name) } ?: throw IOException("$name: nothing to read")
        // A GIF goes as it is (its frames): a picture when it has a first frame to show.
        val thumb = if (mime.equals("image/gif", true)) BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.let { scaled(it, THUMB_EDGE) } else null
        return Attachment(seq.incrementAndGet(), name, mime, bytes, thumb)
    }

    private fun readCapped(ctx: Context, input: InputStream, name: String): ByteArray {
        val max = MAX_MB * 1024 * 1024
        val out = ByteArrayOutputStream()
        val buf = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            check(out.size() <= max) { ctx.getString(R.string.attachment_too_big, name, MAX_MB) }
        }
        return out.toByteArray()
    }

    private fun decode(ctx: Context, uri: Uri): Bitmap {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            // ImageDecoder reads HEIC and turns the picture as the camera's EXIF says.
            return ImageDecoder.decodeBitmap(ImageDecoder.createSource(ctx.contentResolver, uri)) { dec, info, _ ->
                val f = LONG_EDGE.toFloat() / maxOf(info.size.width, info.size.height)
                if (f < 1f) dec.setTargetSize((info.size.width * f).roundToInt(), (info.size.height * f).roundToInt())
                dec.allocator = ImageDecoder.ALLOCATOR_SOFTWARE // compress() needs a software bitmap
            }
        }
        // Android 8: sampled down while decoding, then turned by hand.
        val cr = ctx.contentResolver
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        cr.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= LONG_EDGE) sample *= 2
        val bmp = cr.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) }
            ?: throw IOException("this picture cannot be read here")
        val degrees = when (cr.openInputStream(uri)?.use { ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL) }) {
            ExifInterface.ORIENTATION_ROTATE_90 -> 90f
            ExifInterface.ORIENTATION_ROTATE_180 -> 180f
            ExifInterface.ORIENTATION_ROTATE_270 -> 270f
            else -> 0f
        }
        val turned = if (degrees != 0f) Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, Matrix().apply { postRotate(degrees) }, true) else bmp
        return scaled(turned, LONG_EDGE)
    }

    private fun scaled(b: Bitmap, edge: Int): Bitmap {
        val f = edge.toFloat() / maxOf(b.width, b.height)
        if (f >= 1f) return b
        return Bitmap.createScaledBitmap(b, (b.width * f).roundToInt().coerceAtLeast(1), (b.height * f).roundToInt().coerceAtLeast(1), true)
    }
}
