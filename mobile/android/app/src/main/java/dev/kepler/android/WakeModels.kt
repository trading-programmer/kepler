package dev.kepler.android

import ai.onnxruntime.OrtEnvironment
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import java.io.File

/**
 * The optional wake word. The app ships no models: the user imports openWakeWord's two shared feature models
 * (melspectrogram, embedding) and one classifier per wake word, named by its file ("kepler.onnx" → "kepler"). They are
 * kept in the app's files directory; the wake word is offered while both feature models and at least one word are there.
 */
object WakeModels {
    enum class Feature(val file: String) {
        Mel("melspectrogram.onnx"),
        Embedding("embedding_model.onnx"),
    }

    private val _ready = MutableStateFlow(false)
    /** Both feature models and at least one wake word: the wake word can run. */
    val ready: StateFlow<Boolean> = _ready.asStateFlow()

    private val _features = MutableStateFlow<Set<Feature>>(emptySet())
    val features: StateFlow<Set<Feature>> = _features.asStateFlow()

    private val _words = MutableStateFlow<List<String>>(emptyList())
    /** The imported wake words by name, sorted. */
    val words: StateFlow<List<String>> = _words.asStateFlow()

    private fun dir(ctx: Context) = File(ctx.filesDir, "wakeword")
    private fun wordsDir(ctx: Context) = File(dir(ctx), "words")

    fun file(ctx: Context, feature: Feature) = File(dir(ctx), feature.file)
    fun wordFile(ctx: Context, word: String) = File(wordsDir(ctx), "$word.onnx")

    fun load(ctx: Context) {
        // Before there were several words, the one classifier was wakeword.onnx.
        val old = File(dir(ctx), "wakeword.onnx")
        if (old.isFile) {
            wordsDir(ctx).mkdirs()
            check(old.renameTo(wordFile(ctx, "wakeword"))) { "the wake-word model could not be moved" }
        }
        _features.value = Feature.entries.filter { file(ctx, it).isFile }.toSet()
        _words.value = wordsDir(ctx).listFiles { f -> f.isFile && f.name.endsWith(".onnx") }
            ?.map { it.name.removeSuffix(".onnx") }?.sorted().orEmpty()
        _ready.value = _features.value.size == Feature.entries.size && _words.value.isNotEmpty()
    }

    /** A wake word's name from its model's file name: "Hey_Nova v0.1.onnx" → "hey_nova_v0_1". */
    fun wordName(fileName: String): String =
        fileName.substringBeforeLast('.').lowercase().replace(Regex("[^a-z0-9]+"), "_").trim('_')
            .ifEmpty { error("the file's name gives the word no name") }

    suspend fun importFeature(ctx: Context, feature: Feature, uri: Uri) = store(ctx, uri, file(ctx, feature))

    /** Imports a wake word's classifier under the name its file gives; returns that name. */
    suspend fun importWord(ctx: Context, uri: Uri): String {
        val name = wordName(displayName(ctx, uri))
        store(ctx, uri, wordFile(ctx, name))
        return name
    }

    /** Removes one wake word; the wake word service is stopped first. */
    fun removeWord(ctx: Context, word: String) {
        WakeWordService.stop(ctx)
        wordFile(ctx, word).delete()
        WakeVerifier.remove(ctx, word)
        load(ctx)
    }

    /** Removes all imported models; the wake word service is stopped first. */
    fun clear(ctx: Context) {
        WakeWordService.stop(ctx)
        dir(ctx).deleteRecursively()
        load(ctx)
    }

    /**
     * Copies the picked file to [target]. It must load as an ONNX model (the session is opened once and closed);
     * anything else is refused and nothing is kept.
     */
    private suspend fun store(ctx: Context, uri: Uri, target: File) = withContext(Dispatchers.IO) {
        val bytes = ctx.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: error("the file could not be read")
        OrtEnvironment.getEnvironment().createSession(bytes).close()
        target.parentFile?.mkdirs()
        val tmp = File(target.parentFile, "${target.name}.tmp")
        tmp.writeBytes(bytes)
        check(tmp.renameTo(target)) { "the model could not be stored" }
        load(ctx)
    }

    private fun displayName(ctx: Context, uri: Uri): String =
        ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        } ?: error("the file has no name")
}
