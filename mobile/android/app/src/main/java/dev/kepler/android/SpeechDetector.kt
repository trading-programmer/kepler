package dev.kepler.android

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import java.nio.FloatBuffer

/**
 * Whether a stretch of audio is someone speaking: Silero VAD v5 (assets/silero_vad.onnx, MIT, licences/), which tells
 * speech from music and noise where a loudness threshold cannot. One per recording: it keeps the model's state and the
 * last [CONTEXT] samples, which v5 needs in front of each [FRAME] (without them it hears no speech at all).
 */
class SpeechDetector(context: Context) {
    companion object {
        const val FRAME = 512      // 32 ms at 16 kHz
        private const val CONTEXT = 64
        private const val SAMPLE_RATE = 16000L

        // One session for the app: the model is the same for every recording.
        @Volatile private var shared: OrtSession? = null

        private fun session(ctx: Context): OrtSession = shared ?: synchronized(this) {
            shared ?: OrtEnvironment.getEnvironment().createSession(
                ctx.assets.open("silero_vad.onnx").use { it.readBytes() },
                OrtSession.SessionOptions().apply {
                    setIntraOpNumThreads(1)
                    setInterOpNumThreads(1)
                    addConfigEntry("session.intra_op.allow_spinning", "0")
                },
            ).also { shared = it }
        }
    }

    private val env = OrtEnvironment.getEnvironment()
    private val session = session(context.applicationContext)
    private var state = FloatArray(2 * 128)
    private val window = FloatArray(CONTEXT + FRAME)

    /** The chance that [frame] (512 int16 samples) is speech. */
    fun probability(frame: ShortArray): Float {
        require(frame.size == FRAME) { "expected $FRAME samples, got ${frame.size}" }
        System.arraycopy(window, FRAME, window, 0, CONTEXT)
        for (i in 0 until FRAME) window[CONTEXT + i] = frame[i] / 32768f
        OnnxTensor.createTensor(env, FloatBuffer.wrap(window), longArrayOf(1, (CONTEXT + FRAME).toLong())).use { input ->
            OnnxTensor.createTensor(env, FloatBuffer.wrap(state), longArrayOf(2, 1, 128)).use { st ->
                OnnxTensor.createTensor(env, SAMPLE_RATE).use { sr ->
                    session.run(mapOf("input" to input, "state" to st, "sr" to sr)).use { out ->
                        @Suppress("UNCHECKED_CAST")
                        val p = (out[0].value as Array<FloatArray>)[0][0]
                        @Suppress("UNCHECKED_CAST")
                        val next = out[1].value as Array<Array<FloatArray>>
                        state = FloatArray(2 * 128) { next[it / 128][0][it % 128] }
                        return p
                    }
                }
            }
        }
    }

}
