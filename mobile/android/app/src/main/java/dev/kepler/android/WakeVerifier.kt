package dev.kepler.android

import android.content.Context
import kotlinx.serialization.Serializable
import java.io.File
import kotlin.math.exp
import kotlin.math.sqrt

/**
 * A wake word's voice check (Settings → Wake word → Voice): a logistic regression on the embedding window the word's
 * model saw when it fired (16 × 96 values, WakeWordDetector.window), trained on the phone from the owner saying the word
 * (yes) and the owner's other speech and the room (no). The word's model finds the word; this asks whether it was the
 * owner who said it — what a TV or another voice says stays quiet.
 */
@Serializable
class WakeVerifier(
    val mean: FloatArray,
    val scale: FloatArray,
    val weights: FloatArray,
    val bias: Float,
    val threshold: Float = THRESHOLD,
) {
    /** The chance the window is the owner saying the word. */
    fun score(window: FloatArray): Float {
        require(window.size == weights.size) { "window of ${window.size}, the check takes ${weights.size}" }
        var z = bias.toDouble()
        for (i in weights.indices) z += weights[i] * ((window[i] - mean[i]) / scale[i])
        return sigmoid(z).toFloat()
    }

    fun passes(window: FloatArray): Boolean = score(window) >= threshold

    companion object {
        const val DIM = WakeWordDetector.CLASSIFIER_FRAMES * WakeWordDetector.EMBED_DIM
        const val THRESHOLD = 0.5f

        private fun sigmoid(z: Double) = 1.0 / (1.0 + exp(-z))

        /**
         * Trains on standardized windows with balanced classes (a few dozen yes against hundreds of no) and an L2 penalty
         * that keeps 1536 weights from learning the few yes windows by heart. Gradient descent with Nesterov momentum; its
         * step from the data (1 / the loss's Lipschitz bound), so it converges whatever the windows' scale.
         */
        fun train(yes: List<FloatArray>, no: List<FloatArray>, l2: Double = 1.0, steps: Int = 400): WakeVerifier {
            require(yes.size >= 5) { "too few samples of the word: ${yes.size}" }
            require(no.size >= 20) { "too few samples without it: ${no.size}" }
            val all = yes + no
            val n = all.size
            val mean = FloatArray(DIM)
            val scale = FloatArray(DIM)
            for (x in all) for (i in 0 until DIM) mean[i] += x[i] / n
            for (x in all) for (i in 0 until DIM) { val d = x[i] - mean[i]; scale[i] += d * d / n }
            for (i in 0 until DIM) scale[i] = maxOf(sqrt(scale[i]), 1e-3f)
            val z = all.map { x -> FloatArray(DIM) { i -> (x[i] - mean[i]) / scale[i] } }
            val label = DoubleArray(n) { if (it < yes.size) 1.0 else 0.0 }
            // Each class weighs half of the loss.
            val weight = DoubleArray(n) { if (it < yes.size) 0.5 / yes.size else 0.5 / no.size }
            // The weights sum to 1, so the loss's curvature is at most a quarter of the largest |x|² (+1 for the bias).
            val penalty = l2 / n
            val rate = 1.0 / (0.25 * (z.maxOf { x -> x.sumOf { (it * it).toDouble() } } + 1.0) + penalty)
            val w = DoubleArray(DIM)
            var b = 0.0
            val prev = DoubleArray(DIM)
            var prevB = 0.0
            val look = DoubleArray(DIM)
            val grad = DoubleArray(DIM)
            for (t in 1..steps) {
                // Nesterov: the gradient at the point momentum leads to.
                val m = (t - 1.0) / (t + 2.0)
                for (i in 0 until DIM) look[i] = w[i] + m * (w[i] - prev[i])
                val lookB = b + m * (b - prevB)
                grad.fill(0.0)
                var gb = 0.0
                for (k in 0 until n) {
                    val x = z[k]
                    var s = lookB
                    for (i in 0 until DIM) s += look[i] * x[i]
                    val e = (sigmoid(s) - label[k]) * weight[k]
                    for (i in 0 until DIM) grad[i] += e * x[i]
                    gb += e
                }
                w.copyInto(prev)
                prevB = b
                for (i in 0 until DIM) w[i] = look[i] - rate * (grad[i] + penalty * look[i])
                b = lookB - rate * gb
            }
            return WakeVerifier(mean, scale, FloatArray(DIM) { w[it].toFloat() }, b.toFloat())
        }

        fun file(ctx: Context, word: String): File = File(WakeModels.wordFile(ctx, word).parentFile, "$word.voice.json")

        fun load(ctx: Context, word: String): WakeVerifier? =
            file(ctx, word).takeIf { it.isFile }?.let { serverJson.decodeFromString(serializer(), it.readText()) }

        fun save(ctx: Context, word: String, v: WakeVerifier) {
            val f = file(ctx, word)
            f.parentFile?.mkdirs()
            val tmp = File(f.parentFile, "${f.name}.tmp")
            tmp.writeText(serverJson.encodeToString(serializer(), v))
            check(tmp.renameTo(f)) { "the voice check could not be stored" }
        }

        fun remove(ctx: Context, word: String) {
            file(ctx, word).delete()
        }
    }
}
