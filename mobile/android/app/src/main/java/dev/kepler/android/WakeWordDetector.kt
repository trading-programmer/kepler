package dev.kepler.android

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context

/**
 * openWakeWord 3-stage pipeline on-device, on the models imported in Settings (WakeModels):
 *   1280 int16 samples (80 ms @ 16 kHz) → melspectrogram → embedding → classifier score.
 *
 * Mel bins:        32
 * Embed window:    76 mel frames (~1.2 s)
 * Classifier:      16 embeddings (~1.3 s)
 *
 * Call `process(samples)` with back-to-back 1280-sample chunks. Returns a
 * confidence score ∈ [0, 1] once the internal buffers are warmed up.
 */
class WakeWordDetector(context: Context) {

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
    private val wakeSession: OrtSession

    private val melInputName: String
    private val embedInputName: String
    private val wakeInputName: String

    private val melBuffer = ArrayDeque<FloatArray>()     // each = 32 mel bins
    private val embedBuffer = ArrayDeque<FloatArray>()   // each = 96-dim

    init {
        env.setTelemetry(false)
        melSession = env.createSession(WakeModels.file(context, WakeModels.Kind.Mel).readBytes())
        embedSession = env.createSession(WakeModels.file(context, WakeModels.Kind.Embedding).readBytes())
        wakeSession = env.createSession(WakeModels.file(context, WakeModels.Kind.Wake).readBytes())
        melInputName = melSession.inputNames.first()
        embedInputName = embedSession.inputNames.first()
        wakeInputName = wakeSession.inputNames.first()
    }

    /**
     * Feed one 80 ms chunk (1280 samples) of 16 kHz mono PCM.
     * Returns confidence 0..1. Early calls (buffer cold) return 0.
     */
    fun process(samples: ShortArray): Float {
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

        if (melBuffer.size < EMBED_FRAMES) return 0f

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

        if (embedBuffer.size < CLASSIFIER_FRAMES) return 0f

        // Stage 3: Classifier on last 16 embeddings
        // Shape (1, 16, 96) float32
        val classInputArr = Array(1) {
            Array(CLASSIFIER_FRAMES) { i -> embedBuffer.elementAt(i) }
        }
        val classTensor = OnnxTensor.createTensor(env, classInputArr)
        val score: Float = try {
            val out = wakeSession.run(mapOf(wakeInputName to classTensor))
            @Suppress("UNCHECKED_CAST")
            val arr = out[0].value as Array<FloatArray>
            out.close()
            arr[0][0]
        } finally {
            classTensor.close()
        }
        return score
    }

    fun reset() {
        melBuffer.clear()
        embedBuffer.clear()
    }

    fun close() {
        try { melSession.close() } catch (_: Exception) {}
        try { embedSession.close() } catch (_: Exception) {}
        try { wakeSession.close() } catch (_: Exception) {}
    }
}
