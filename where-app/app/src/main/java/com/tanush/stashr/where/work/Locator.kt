package com.tanush.stashr.where.work

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Looper
import androidx.core.content.ContextCompat
import com.tanush.stashr.where.core.Prefs
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.Executors
import kotlin.coroutines.resume

/** One position fix. speed is in m/s, or null when the phone does not know it. */
data class Fix(val lat: Double, val lon: Double, val acc: Float, val at: Long, val speed: Float?)

/**
 * Takes ONE fix and stops: the network provider first (cheap), GPS only when the network fix is missing or worse than
 * 300 m. Nothing stays on between checks.
 */
object Locator {
    fun hasPermission(ctx: Context) =
        ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
        ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    fun toFix(l: Location) = Fix(l.latitude, l.longitude, if (l.hasAccuracy()) l.accuracy else 0f, if (l.time > 0) l.time else System.currentTimeMillis(), if (l.hasSpeed()) l.speed else null)

    @SuppressLint("MissingPermission")
    suspend fun one(ctx: Context, live: Boolean = false, networkOnly: Boolean = false, precise: Boolean = false, wantSpeed: Boolean = false, offline: Boolean = false, allowGps: Boolean = true): Fix? {
        if (!hasPermission(ctx)) return null
        val lm = ctx.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return null
        if (offline) return offlineFix(ctx, lm, allowGps)
        return try {
            var best: Location? = null
            val timeout = if (live) 15_000L else 20_000L
            // Google's fused location first (the phone picks Wi-Fi/cell/GPS for the least battery): GPS-grade only when a speed or a strict fix is needed.
            val fused = PlayLoc.one(ctx, highAccuracy = wantSpeed || live || precise, timeoutMs = if (wantSpeed || live || precise) 15_000L else 10_000L)
            if (fused != null) Prefs(ctx).cost(if (wantSpeed || live || precise) "gpsFixes" else "fusedFixes")
            if (fused != null && fused.hasAccuracy() && fused.accuracy <= (if (live || precise) 100f else 300f) && (!wantSpeed || fused.hasSpeed())) return toFix(fused)
            // precise (near a place): the same strict rules as live mode, a fresh fix that is good enough to tell 50 metres apart
            val strict = live || precise
            if (safeEnabled(lm, LocationManager.NETWORK_PROVIDER)) best = fresh(lm, LocationManager.NETWORK_PROVIDER, timeout, strict)
            // Live mode wants a fix that is good enough to draw on a map: GPS when the network fix is worse than 100 m.
            // wantSpeed (heading home): the network fix has no speed, and the arrival time needs one, so GPS is asked for too.
            if (!networkOnly && (best == null || (wantSpeed && !best.hasSpeed()) || (best.hasAccuracy() && best.accuracy > (if (strict) 100f else 300f))) && safeEnabled(lm, LocationManager.GPS_PROVIDER)) {
                val gps = fresh(lm, LocationManager.GPS_PROVIDER, if (strict) timeout else 12_000L, strict)
                if (gps != null) { best = gps; Prefs(ctx).cost("gpsFixes") }
            }
            best?.let { toFix(it) }
        } catch (e: SecurityException) { null } catch (e: Exception) { null }
    }

    /**
     * No internet: the fused and network providers cannot answer, so waiting for them only burns battery. A fix another app took in the
     * last three minutes is used (free); otherwise GPS is asked once and given up after 15 seconds, unless [allowGps] is off (low battery).
     */
    @SuppressLint("MissingPermission")
    private suspend fun offlineFix(ctx: Context, lm: LocationManager, allowGps: Boolean): Fix? {
        return try {
            var best: Location? = null
            for (provider in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER)) {
                val last = try { lm.getLastKnownLocation(provider) } catch (e: Exception) { null } ?: continue
                if (System.currentTimeMillis() - last.time < 3 * 60_000L && (best == null || last.time > best.time)) best = last
            }
            if (best != null) return toFix(best)
            if (!allowGps || !safeEnabled(lm, LocationManager.GPS_PROVIDER)) return null
            val gps = fresh(lm, LocationManager.GPS_PROVIDER, 15_000L, true)
            if (gps != null) Prefs(ctx).cost("gpsFixes")
            gps?.let { toFix(it) }
        } catch (e: SecurityException) { null } catch (e: Exception) { null }
    }

    private fun safeEnabled(lm: LocationManager, provider: String) = try { lm.isProviderEnabled(provider) } catch (e: Exception) { false }

    @SuppressLint("MissingPermission")
    private suspend fun fresh(lm: LocationManager, provider: String, timeoutMs: Long = 20_000, live: Boolean = false): Location? {
        if (Build.VERSION.SDK_INT >= 30) {
            val exec = Executors.newSingleThreadExecutor()
            try {
                return withTimeoutOrNull(timeoutMs) {
                    suspendCancellableCoroutine<Location?> { cont ->
                        val signal = android.os.CancellationSignal()
                        cont.invokeOnCancellation { signal.cancel() }
                        lm.getCurrentLocation(provider, signal, exec) { loc -> if (cont.isActive) cont.resume(loc) }
                    }
                }
            } finally { exec.shutdown() }
        }
        val last = lm.getLastKnownLocation(provider)
        // Live mode never reuses an old position.
        if (!live && last != null && System.currentTimeMillis() - last.time < 5 * 60_000) return last
        return withTimeoutOrNull(timeoutMs) {
            suspendCancellableCoroutine<Location?> { cont ->
                @Suppress("DEPRECATION")
                lm.requestSingleUpdate(provider, { loc -> if (cont.isActive) cont.resume(loc) }, Looper.getMainLooper())
            }
        } ?: (if (live) null else last)
    }
}
