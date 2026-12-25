package dev.kepler.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Geocoder
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.CancellationSignal
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.Instant
import kotlin.math.min

/** What a Kepler may know of where the owner is: nothing, whether they are at home or out, or the place. */
@Serializable
enum class Share { Off, Home, Exact }

/** Whether home could be marked: the phone does not know where it is, or only roughly. */
enum class HomeMark { Done, Lost, Vague }

/** The owner's home as they marked it; it stays on the phone. */
@Serializable
data class HomePlace(val lat: Double, val lon: Double)

/**
 * Where the owner is, told to the Keplers that may know it (SavedServer.share, off unless turned on; plugins/whereabouts
 * there): with each background round, while the app is open, and when they leave home or come back. Whether that is home
 * the phone works out itself. A tablet lies about at home: it tells nothing.
 *
 * No Kepler ever keeps more than it may know: what is told and what is taken back go one after the other ([turn]), what it
 * may know is read again right before it is told, and a word that could not be taken back is tried again (Settings.forgetting).
 */
object Whereabouts {
    private const val TAG = "Whereabouts"
    private const val PATH = "/api/plugins/whereabouts/here"
    private const val HOME_M = 150f
    private const val FRESH_MS = 3 * 60_000L
    private const val STALE_MS = 15 * 60_000L
    private const val FIND_MS = 20_000L
    private const val PLACE_MS = 5_000L
    private const val SURE_M = 100f // a home marked by a vaguer place would be the wrong one
    private const val VAGUE_M = 500f
    private val turn = Mutex()

    fun offered(ctx: Context) = ctx.resources.configuration.smallestScreenWidthDp < 600

    private fun granted(ctx: Context, permission: String) = ContextCompat.checkSelfPermission(ctx, permission) == PackageManager.PERMISSION_GRANTED
    private fun exactly(ctx: Context) = granted(ctx, Manifest.permission.ACCESS_FINE_LOCATION)
    /** The app may ask where the phone is, while it is open at least. */
    fun may(ctx: Context) = exactly(ctx) || granted(ctx, Manifest.permission.ACCESS_COARSE_LOCATION)
    /** … and while it is closed. */
    fun always(ctx: Context) = may(ctx) && (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || granted(ctx, Manifest.permission.ACCESS_BACKGROUND_LOCATION))

    /** At home or not, [distance] metres from it; null: a place known only to [accuracy] metres does not tell. */
    fun atHome(distance: Float, accuracy: Float): Boolean? = when {
        accuracy > VAGUE_M && distance - accuracy <= HOME_M -> null
        distance <= HOME_M + min(accuracy, 100f) -> true
        distance - accuracy > HOME_M -> false
        else -> null
    }

    /** What a Kepler with [share] is told, null for nothing. */
    fun word(share: Share, at: Instant, home: Boolean?, lat: Double, lon: Double, accuracy: Float, place: String?): JsonObject? = when (share) {
        Share.Off -> null
        Share.Home -> home?.let { buildJsonObject { put("at", at.toString()); put("home", it) } }
        Share.Exact -> buildJsonObject {
            put("at", at.toString()); put("home", home)
            put("lat", lat); put("lon", lon); put("accuracy", accuracy)
            if (place != null) put("place", place.take(200))
        }
    }

    suspend fun report(ctx: Context) {
        takeBack(ctx)
        val keplers = Settings.servers(ctx).first().filter { it.share != Share.Off }
        if (keplers.isEmpty() || !offered(ctx) || !may(ctx)) return
        val here = find(ctx) ?: run { Log.i(TAG, "the phone does not know where it is"); return }
        val home = Settings.home(ctx).first()?.let { atHome(distance(here, it), here.accuracy) }
        val place = if (keplers.any { it.share == Share.Exact }) placeOf(ctx, here) else null
        val at = Instant.ofEpochMilli(System.currentTimeMillis() - age(here))
        for (id in keplers.map { it.id }) turn.withLock {
            val k = Settings.serverOf(ctx, id) // looking took a while: it may be another choice by now, or none
            val word = k?.let { word(it.share, at, home, here.latitude, here.longitude, here.accuracy, place) }
            if (k != null && word != null && Settings.forgetting(ctx).first().none { it.url == k.url }) quietly(k) { Server.post(k.config, PATH, word) }
        }
    }

    /** The Kepler [id] may know [share] from now on; where that is less than before, it forgets what it knew. */
    suspend fun share(ctx: Context, id: String, share: Share) {
        Settings.setShare(ctx, id, share)
        takeBack(ctx)
        watch(ctx)
        if (share != Share.Off) report(ctx)
    }

    /**
     * What a Kepler may no longer know (Settings.forgetting) is taken back, after whatever is being told just now. An answer
     * is an answer: without the plugin or with another token there is nothing of ours there. One that does not answer is
     * asked again with the next report.
     */
    suspend fun takeBack(ctx: Context) = turn.withLock {
        for (server in Settings.forgetting(ctx).first()) {
            val answered = try { Server.delete(server.config, PATH); true } catch (e: CancellationException) { throw e } catch (e: ServerHttpException) { e.code < 500 } catch (e: Exception) { Log.w(TAG, "${server.label} is to forget, but: ${e.message}"); false }
            if (answered) Settings.forgot(ctx, server)
        }
    }

    /** Here is home, or why not. */
    suspend fun setHome(ctx: Context): HomeMark {
        val here = find(ctx) ?: return HomeMark.Lost
        if (here.accuracy > SURE_M) return HomeMark.Vague
        Settings.setHome(ctx, HomePlace(here.latitude, here.longitude))
        watch(ctx)
        report(ctx)
        return HomeMark.Done
    }

    /** Leaving home and coming back are told in between, as soon as Android lets a closed app know. Set anew at each start: a restart of the phone forgets it. */
    @SuppressLint("MissingPermission")
    suspend fun watch(ctx: Context) {
        val manager = ctx.getSystemService(LocationManager::class.java) ?: return
        val crossed = PendingIntent.getBroadcast(ctx, 0, Intent(ctx, HomeReceiver::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0))
        val home = Settings.home(ctx).first()
        val wanted = offered(ctx) && Settings.servers(ctx).first().any { it.share != Share.Off }
        try {
            if (exactly(ctx)) manager.removeProximityAlert(crossed)
            if (wanted && home != null && exactly(ctx) && always(ctx)) manager.addProximityAlert(home.lat, home.lon, HOME_M, -1, crossed)
        } catch (e: RuntimeException) { Log.w(TAG, "home is not watched: ${e.message}") } // it runs as the app starts: not worth the app
    }

    private fun age(l: Location) = (SystemClock.elapsedRealtimeNanos() - l.elapsedRealtimeNanos) / 1_000_000
    private fun distance(l: Location, home: HomePlace) = FloatArray(1).also { Location.distanceBetween(l.latitude, l.longitude, home.lat, home.lon, it) }[0]

    // A place just found (by another app, say) will do; else the phone looks, what costs least first.
    @SuppressLint("MissingPermission")
    private suspend fun find(ctx: Context): Location? = try { look(ctx) } catch (e: CancellationException) { throw e } catch (e: RuntimeException) { Log.w(TAG, "not found: ${e.message}"); null }

    @SuppressLint("MissingPermission")
    private suspend fun look(ctx: Context): Location? {
        val manager = ctx.getSystemService(LocationManager::class.java) ?: return null
        val by = listOf("fused", LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER)
            .filter { it in manager.allProviders && manager.isProviderEnabled(it) && (it != LocationManager.GPS_PROVIDER || exactly(ctx)) }
        fun known(ms: Long) = by.mapNotNull { manager.getLastKnownLocation(it) }.filter { age(it) < ms }.minByOrNull { it.accuracy }
        known(FRESH_MS)?.takeIf { it.accuracy <= 100 }?.let { return it }
        for (provider in by) {
            val found = withTimeoutOrNull(FIND_MS) {
                suspendCancellableCoroutine { cont ->
                    val stop = CancellationSignal()
                    cont.invokeOnCancellation { stop.cancel() }
                    LocationManagerCompat.getCurrentLocation(manager, provider, stop, ContextCompat.getMainExecutor(ctx)) { if (cont.isActive) cont.resumeWith(Result.success(it)) }
                }
            }
            if (found != null) return found
        }
        return known(STALE_MS)
    }

    // The address as the phone's own service knows it; without one the numbers have to do.
    @Suppress("DEPRECATION")
    private suspend fun placeOf(ctx: Context, l: Location): String? {
        if (!Geocoder.isPresent()) return null
        return withTimeoutOrNull(PLACE_MS) {
            withContext(Dispatchers.IO) { runCatching { Geocoder(ctx).getFromLocation(l.latitude, l.longitude, 1)?.firstOrNull()?.getAddressLine(0) }.getOrNull() }
        }
    }

    private suspend fun quietly(server: SavedServer, send: suspend () -> Unit) {
        try { send() } catch (e: CancellationException) { throw e } catch (e: Exception) { Log.w(TAG, "${server.label}: ${e.message}") }
    }
}

/** Home left or reached (Whereabouts.watch): told by a piece of work of its own, a receiver has only seconds. */
class HomeReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        WorkManager.getInstance(ctx).enqueueUniqueWork("kepler-home", ExistingWorkPolicy.REPLACE, OneTimeWorkRequestBuilder<WhereaboutsWork>().build())
    }
}

class WhereaboutsWork(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result { Whereabouts.report(applicationContext); return Result.success() }
}
