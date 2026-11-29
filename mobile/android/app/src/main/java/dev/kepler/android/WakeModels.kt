package dev.kepler.android

import ai.onnxruntime.OrtEnvironment
import android.content.Context
import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import java.io.File

/**
 * The optional wake word. The app ships no models: the user imports an openWakeWord-compatible set in Settings — the
 * wake-word classifier plus openWakeWord's two shared feature models (melspectrogram, embedding). They are kept in
 * the app's files directory; the wake word is offered only while all three are there.
 */
object WakeModels {
    enum class Kind(val file: String) {
        Wake("wakeword.onnx"),
        Mel("melspectrogram.onnx"),
        Embedding("embedding_model.onnx"),
    }

    private val _ready = MutableStateFlow(false)
    /** All three models present: the wake word can run. */
    val ready: StateFlow<Boolean> = _ready.asStateFlow()

    private val _present = MutableStateFlow<Set<Kind>>(emptySet())
    val present: StateFlow<Set<Kind>> = _present.asStateFlow()

    private fun dir(ctx: Context) = File(ctx.filesDir, "wakeword")

    fun file(ctx: Context, kind: Kind) = File(dir(ctx), kind.file)

    fun load(ctx: Context) {
        val have = Kind.entries.filter { file(ctx, it).isFile }.toSet()
        _present.value = have
        _ready.value = have.size == Kind.entries.size
    }

    /**
     * Copies the picked file in as [kind]. It must load as an ONNX model (the session is opened once and closed);
     * anything else is refused and nothing is kept.
     */
    suspend fun import(ctx: Context, kind: Kind, uri: Uri) = withContext(Dispatchers.IO) {
        val bytes = ctx.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: error("the file could not be read")
        OrtEnvironment.getEnvironment().createSession(bytes).close()
        val target = file(ctx, kind)
        target.parentFile?.mkdirs()
        val tmp = File(target.parentFile, "${target.name}.tmp")
        tmp.writeBytes(bytes)
        check(tmp.renameTo(target)) { "the model could not be stored" }
        load(ctx)
    }

    /** Removes the imported models; the wake word service is stopped first. */
    fun clear(ctx: Context) {
        WakeWordService.stop(ctx)
        dir(ctx).deleteRecursively()
        load(ctx)
    }
}
