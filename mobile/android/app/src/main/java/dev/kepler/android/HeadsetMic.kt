package dev.kepler.android

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.util.Log

/**
 * An owner turn recorded through a connected Bluetooth headset's microphone (earbuds), the phone's own mic otherwise.
 * Communication routing is what opens the headset's mic link (SCO / LE audio); [release] gives it back when the
 * recording ends, so the answer plays over the headset's media profile again.
 */
class HeadsetMic private constructor(
    private val audio: AudioManager?,
    /** The headset's input to prefer on the recorder; null: the default input (routing alone may still pick the headset). */
    val input: AudioDeviceInfo?,
) {

    companion object {
        private const val TAG = "HeadsetMic"

        fun acquire(ctx: Context): HeadsetMic {
            // setCommunicationDevice is Android 12+; older phones record from the built-in mic as before.
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
                Log.i(TAG, "recording from the default mic (headset routing needs Android 12)")
                return HeadsetMic(null, null)
            }
            val audio = ctx.getSystemService(AudioManager::class.java)
            val headset = audio.availableCommunicationDevices.firstOrNull {
                it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || it.type == AudioDeviceInfo.TYPE_BLE_HEADSET
            }
            if (headset == null) {
                Log.i(TAG, "no Bluetooth headset — recording from the built-in mic")
                return HeadsetMic(null, null)
            }
            if (!audio.setCommunicationDevice(headset)) {
                Log.w(TAG, "routing to ${headset.productName} refused — recording from the built-in mic")
                return HeadsetMic(null, null)
            }
            val input = audio.getDevices(AudioManager.GET_DEVICES_INPUTS)
                .firstOrNull { it.type == headset.type && it.address == headset.address }
            Log.i(TAG, "recording from ${headset.productName} (type ${headset.type}, input ${if (input != null) "found" else "by routing only"})")
            return HeadsetMic(audio, input)
        }
    }

    fun release() {
        if (audio == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        audio.clearCommunicationDevice()
    }
}
