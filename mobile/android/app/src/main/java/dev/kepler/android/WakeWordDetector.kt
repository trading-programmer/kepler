package dev.kepler.android

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context

/**
 * openWakeWord 3-stage pipeline on-device, on the models imported in Settings (WakeModels):
 *   1280 int16 samples (80 ms @ 16 kHz) → melspectrogram → embedding → one classifier score per wake word.
 * The feature stages run once for all [words]; each word adds only its small classifier.
 *
 * Mel bins:        32
 * Embed window:    76 mel frames (~1.2 s)
 * Classifier:      16 embeddings (~1.3 s)
 *
 * Call `process(samples)` with back-to-back 1280-sample chunks. Returns one
 * confidence score ∈ [0, 1] per word, in [words]' order, once the internal buffers are warmed up.
 */
class WakeWordDetector(context: Context, val words: List<String>) {

    companion object {
        const val SAMPLE_RATE = 16000
        const val CHUNK_SAMPLES = 1280   // 80 ms
        const val MEL_BINS = 32
        const val EMBED_FRAMES = 76      // mel frames per embedding
        const val EMBED_DIM = 96
        const val CLASSIFIER_FRAMES = 16 // embeddings per classifier call
    }

    private val env: OrtEnvironment = OrtEnvironment.getEnvironment()
    private val melSession: OrtSession
    private val embedSession: OrtSession
    private val wakeSessions: List<OrtSession>

    private val melInputName: String
    private val embedInputName: String
    private val wakeInputNames: List<String>

    private val melBuffer = ArrayDeque<FloatArray>()     // each = 32 mel bins
    private val embedBuffer = ArrayDeque<FloatArray>()   // each = 96-dim

    init {
        env.setTelemetry(false)
        require(words.isNotEmpty()) { "no wake word to listen for" }
        // One thread, no spinning: the models are small and run every 80 ms around the clock. By default ONNX Runtime
        // takes every core and keeps its idle threads spinning between calls, which costs the battery more than the work.
        val opts = OrtSession.SessionOptions().apply {
            setIntraOpNumThreads(1)
            setInterOpNumThreads(1)
            setExecutionMode(OrtSession.SessionOptions.ExecutionMode.SEQUENTIAL)
            addConfigEntry("session.intra_op.allow_spinning", "0")
            addConfigEntry("session.inter_op.allow_spinning", "0")
        }
        melSession = env.createSession(WakeModels.file(context, WakeModels.Feature.Mel).readBytes(), opts)
        embedSession = env.createSession(WakeModels.file(context, WakeModels.Feature.Embedding).readBytes(), opts)
        wakeSessions = words.map { env.createSession(WakeModels.wordFile(context, it).readBytes(), opts) }
        melInputName = melSession.inputNames.first()
        embedInputName = embedSession.inputNames.first()
        wakeInputNames = wakeSessions.map { it.inputNames.first() }
    }

    /**
     * Feed one 80 ms chunk (1280 samples) of 16 kHz mono PCM.
     * Returns a confidence 0..1 per word. Early calls (buffer cold) return zeros.
     */
    fun process(samples: ShortArray): FloatArray {
        require(samples.size == CHUNK_SAMPLES) { "expected $CHUNK_SAMPLES samples, got ${samples.size}" }

        // int16 → float32 (openWakeWord feeds raw int16-as-float, no [-1,1] normalization)
        val audio = FloatArray(samples.size)
        for (i in samples.indices) audio[i] = samples[i].toFloat()

        // Stage 1: Melspectrogram
        val melInputArr = arrayOf(audio)  // shape (1, N)
        val melTensor = OnnxTensor.createTensor(env, melInputArr)
        val melFrames: Array<FloatArray> = try {
            val out = melSession.run(mapOf(melInputName to melTensor))
            // Expected: (1, 1, K, 32) — unwrap
            @Suppress("UNCHECKED_CAST")
            val arr = out[0].value as Array<Array<Array<FloatArray>>>
            out.close()
            arr[0][0]
        } finally {
            melTensor.close()
        }

        // openWakeWord normalizes: mel = mel/10 + 2
        for (frame in melFrames) {
            for (j in frame.indices) frame[j] = frame[j] / 10f + 2f
            melBuffer.addLast(frame)
        }
        while (melBuffer.size > 256) melBuffer.removeFirst()

        val cold = FloatArray(words.size)
        if (melBuffer.size < EMBED_FRAMES) return cold

        // Stage 2: Embedding on last 76 mel frames
        // Shape (1, 76, 32, 1) float32
        val embedInputArr = Array(1) {
            Array(EMBED_FRAMES) { rowIdx ->
                val melRow = melBuffer.elementAt(melBuffer.size - EMBED_FRAMES + rowIdx)
                Array(MEL_BINS) { colIdx ->
                    floatArrayOf(melRow[colIdx])
                }
            }
        }
        val embedTensor = OnnxTensor.createTensor(env, embedInputArr)
        val embedding: FloatArray = try {
            val out = embedSession.run(mapOf(embedInputName to embedTensor))
            // Expected: (1, 1, 1, 96) — unwrap
            @Suppress("UNCHECKED_CAST")
            val arr = out[0].value as Array<Array<Array<FloatArray>>>
            out.close()
            arr[0][0][0].copyOf()
        } finally {
            embedTensor.close()
        }

        embedBuffer.addLast(embedding)
        while (embedBuffer.size > CLASSIFIER_FRAMES) embedBuffer.removeFirst()

        if (embedBuffer.size < CLASSIFIER_FRAMES) return cold

        // Stage 3: each word's classifier on the last 16 embeddings
        // Shape (1, 16, 96) float32
        val classInputArr = Array(1) {
            Array(CLASSIFIER_FRAMES) { i -> embedBuffer.elementAt(i) }
        }
        val classTensor = OnnxTensor.createTensor(env, classInputArr)
        try {
            return FloatArray(words.size) { w ->
                val out = wakeSessions[w].run(mapOf(wakeInputNames[w] to classTensor))
                @Suppress("UNCHECKED_CAST")
                val arr = out[0].value as Array<FloatArray>
                out.close()
                arr[0][0]
            }
        } finally {
            classTensor.close()
        }
    }

    /** The 16 embeddings the classifiers saw last, flattened (16 × 96, WakeVerifier); null while warming up. */
    fun window(): FloatArray? {
        if (embedBuffer.size < CLASSIFIER_FRAMES) return null
        val out = FloatArray(CLASSIFIER_FRAMES * EMBED_DIM)
        embedBuffer.forEachIndexed { i, e -> e.copyInto(out, i * EMBED_DIM) }
        return out
    }

    fun reset() {
        melBuffer.clear()
        embedBuffer.clear()
    }

    fun close() {
        try { melSession.close() } catch (_: Exception) {}
        try { embedSession.close() } catch (_: Exception) {}
        for (s in wakeSessions) try { s.close() } catch (_: Exception) {}
    }
}
