package dev.kepler.android

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.MediaCodec
import android.media.MediaDataSource
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.max
import kotlin.math.roundToInt

/** Sound as samples: 16 bit, one channel. */
internal class Pcm(val samples: ShortArray, val rate: Int) {
    /** At another rate, straight from one sample to the next: a stand-in voice that goes on in a line begun by another. */
    fun at(other: Int): Pcm {
        if (other == rate) return this
        return Pcm(ShortArray((samples.size.toLong() * other / rate).toInt()) { i ->
            val p = i.toDouble() * rate / other
            val a = samples[p.toInt()].toInt()
            (a + (samples[minOf(p.toInt() + 1, samples.size - 1)] - a) * (p - p.toInt())).roundToInt().toShort()
        }, other)
    }

    companion object {
        /** A plain WAV as the offline voices make it, else (a cloud voice's MP3) what the phone's decoder makes of it. */
        fun of(bytes: ByteArray): Pcm = wav(bytes) ?: decoded(bytes)

        internal fun wav(bytes: ByteArray): Pcm? {
            val b = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
            val plain = bytes.size >= 44 && String(bytes, 0, 4) == "RIFF" && String(bytes, 36, 4) == "data" && b.getShort(22).toInt() == 1 && b.getShort(34).toInt() == 16
            return if (plain) Pcm(ShortArray((bytes.size - 44) / 2) { b.getShort(44 + it * 2) }, b.getInt(24)) else null
        }

        private fun decoded(bytes: ByteArray): Pcm {
            val source = MediaExtractor()
            var codec: MediaCodec? = null
            try {
                source.setDataSource(object : MediaDataSource() {
                    override fun getSize() = bytes.size.toLong()
                    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
                        if (position >= bytes.size) return -1
                        val n = minOf(size, bytes.size - position.toInt())
                        bytes.copyInto(buffer, offset, position.toInt(), position.toInt() + n)
                        return n
                    }
                    override fun close() {}
                })
                check(source.trackCount > 0) { "no sound in it" }
                source.selectTrack(0)
                var format = source.getTrackFormat(0)
                val c = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!).also { codec = it }
                c.configure(format, null, null, 0)
                c.start()
                var out = ShortArray(0)
                var size = 0
                val info = MediaCodec.BufferInfo()
                while (true) {
                    val i = c.dequeueInputBuffer(0)
                    if (i >= 0) {
                        val n = source.readSampleData(c.getInputBuffer(i)!!, 0)
                        c.queueInputBuffer(i, 0, max(n, 0), max(source.sampleTime, 0), if (n < 0) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0)
                        source.advance()
                    }
                    val o = c.dequeueOutputBuffer(info, 10_000)
                    if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) format = c.outputFormat
                    if (o < 0) continue
                    val s = c.getOutputBuffer(o)!!.order(ByteOrder.nativeOrder()).asShortBuffer()
                    val channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    val frames = info.size / 2 / channels
                    if (size + frames > out.size) out = out.copyOf((size + frames) * 2)
                    for (f in 0 until frames) out[size++] = ((0 until channels).sumOf { s.get(f * channels + it).toInt() } / channels).toShort()
                    c.releaseOutputBuffer(o, false)
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return Pcm(out.copyOf(size), format.getInteger(MediaFormat.KEY_SAMPLE_RATE))
                }
            } finally {
                codec?.release()
                source.release()
            }
        }
    }
}

/**
 * A voice as one stream of sound: its pieces join to the sample, wherever in a word they were cut. [ended] after each of
 * them, or with why it could not be played. [call]: made for the phone's call mode ([CallSound]). Main thread.
 */
internal class VoiceLine(private val attributes: AudioAttributes, volume: Float, private val call: Boolean = false, private val ended: (String?) -> Unit) {
    private class Piece(val samples: ShortArray) { var written = 0 }

    private companion object {
        const val TICK_MS = 20L
        const val PAD_MS = 60 // the phone plays only whole portions: so much silence brings out the last of a voice
        const val AHEAD_S = 1 // so much lies with the phone: the main thread may be busy for as long
    }

    private val main = Handler(Looper.getMainLooper())
    private val pieces = ArrayDeque<Piece>() // the first is the one that is heard
    private var track: AudioTrack? = null
    private var tone: CallSound? = null
    private var over = 0L // samples of the pieces heard to their end, as the track counts
    private var pad = 0 // samples of silence behind the last piece
    private var on = false
    private val tick = Runnable { feed() }

    /** The phone's number of this stream, once there is a sound. */
    val session get() = track?.audioSessionId
    /** Something of it is being heard. */
    val isPlaying get() = on && pieces.isNotEmpty()
    var volume = volume
        set(v) { field = v; track?.setVolume(v) }

    fun add(sound: Pcm) {
        val t = track ?: open(sound.rate)
        val samples = sound.at(t.sampleRate).samples
        pieces.addLast(Piece(tone?.clearer(samples) ?: samples))
        if (on) feed()
    }

    fun start() {
        on = true
        track?.play()
        feed()
    }

    /** Held for a moment: all of it goes on where it is. */
    fun hold() {
        on = false
        main.removeCallbacks(tick)
        track?.pause()
    }

    /** Stopped where it is; what has not begun is left out. */
    fun stop() {
        hold()
        val t = track ?: return
        val now = pieces.firstOrNull()
        val heard = (heard(t) - over).toInt()
        t.flush()
        over = 0
        pad = 0
        pieces.clear()
        if (now != null && heard < now.samples.size) pieces.addLast(Piece(now.samples.copyOfRange(max(heard, 0), now.samples.size)))
    }

    /** [afterMs]: its last sound may still be on the way out. */
    fun release(afterMs: Long) {
        if (isPlaying) hold()
        on = false
        main.removeCallbacks(tick)
        pieces.clear()
        val t = track ?: return
        track = null
        main.postDelayed({ t.release() }, afterMs)
    }

    private fun open(rate: Int): AudioTrack {
        val least = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val soon = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S // older phones begin only when all of the buffer is full
        val t = AudioTrack.Builder().setAudioAttributes(attributes).setTransferMode(AudioTrack.MODE_STREAM)
            .setAudioFormat(AudioFormat.Builder().setSampleRate(rate).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setBufferSizeInBytes(if (soon) max(least, rate * 2 * AHEAD_S) else least).build()
        if (soon) t.startThresholdInFrames = rate / 50
        t.setVolume(volume)
        if (call) tone = CallSound(rate)
        if (on) t.play()
        track = t
        return t
    }

    private fun heard(t: AudioTrack) = t.playbackHeadPosition.toLong() and 0xffffffffL

    private fun feed() {
        main.removeCallbacks(tick)
        val t = track ?: return
        for (p in pieces) {
            while (p.written < p.samples.size) {
                val n = t.write(p.samples, p.written, p.samples.size - p.written, AudioTrack.WRITE_NON_BLOCKING)
                if (n < 0) { pieces.clear(); ended("the phone could not play it ($n)"); return }
                if (n == 0) break
                p.written += n
            }
            if (p.written < p.samples.size) break
        }
        val last = pieces.singleOrNull()
        val silence = t.sampleRate * PAD_MS / 1000
        if (last != null && pad == 0 && last.written == last.samples.size && heard(t) >= over + last.samples.size - silence) pad = max(t.write(ShortArray(silence), 0, silence, AudioTrack.WRITE_NON_BLOCKING), 0)
        while (track === t) {
            val p = pieces.firstOrNull() ?: break
            if (p.written < p.samples.size || heard(t) < over + p.samples.size) break
            over += p.samples.size + pad
            pad = 0
            pieces.removeFirst()
            ended(null)
        }
        if (isPlaying) main.postDelayed(tick, TICK_MS)
    }
}
