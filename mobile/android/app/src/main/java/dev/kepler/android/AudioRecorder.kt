package dev.kepler.android

import android.content.Context
import android.media.MediaRecorder
import android.os.Build
import java.io.File

class AudioRecorder(private val context: Context) {
    private var recorder: MediaRecorder? = null
    private var outputFile: File? = null
    private var mic: HeadsetMic? = null

    fun start(): File {
        val file = File(context.cacheDir, "rec_${System.currentTimeMillis()}.m4a")
        val rec = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            MediaRecorder(context)
        } else {
            @Suppress("DEPRECATION")
            MediaRecorder()
        }
        MusicPause.hold(context)
        val headset = HeadsetMic.acquire(context)
        mic = headset
        try {
            rec.apply {
                setAudioSource(MediaRecorder.AudioSource.MIC)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) headset.input?.let { setPreferredDevice(it) }
                setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                setAudioSamplingRate(16000)
                setAudioChannels(1)
                setAudioEncodingBitRate(64000)
                setOutputFile(file.absolutePath)
                prepare()
                start()
            }
        } catch (e: Exception) {
            rec.release()
            releaseMic()
            throw e
        }
        recorder = rec
        outputFile = file
        return file
    }

    fun stop(): File? {
        val file = outputFile
        try {
            recorder?.apply { stop(); release() }
        } catch (_: Exception) {
            // MediaRecorder can throw if stop() is called too early (<1s recording)
        } finally {
            recorder = null
            outputFile = null
            releaseMic()
        }
        return file
    }

    // Peak amplitude (0..32767) since the previous call — push-to-talk mic level.
    fun maxAmplitude(): Int = try { recorder?.maxAmplitude ?: 0 } catch (_: Exception) { 0 }

    fun cancel() {
        try { recorder?.apply { stop(); release() } } catch (_: Exception) {}
        recorder = null
        outputFile?.delete()
        outputFile = null
        releaseMic()
    }

    private fun releaseMic() {
        mic?.release()
        MusicPause.release(context)
        mic = null
    }
}
