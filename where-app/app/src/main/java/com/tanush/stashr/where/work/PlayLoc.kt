package com.tanush.stashr.where.work

import android.annotation.SuppressLint
import android.content.Context
import android.location.Location
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.location.CurrentLocationRequest
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume

/**
 * Google's fused location (Wi-Fi, cell and GPS chosen by the phone for the least battery that meets the accuracy asked for).
 * Everything here quietly answers "not available" on a phone without Google Play services, and the platform location code in
 * [Locator] and [StatusService] carries on as before.
 */
object PlayLoc {
    fun available(ctx: Context): Boolean = try {
        GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(ctx.applicationContext) == ConnectionResult.SUCCESS
    } catch (e: Throwable) { false }

    /** One fix: balanced power (Wi-Fi/cell first) or high accuracy (GPS) when a speed is needed. null when unavailable or nothing came in time. */
    @SuppressLint("MissingPermission")
    suspend fun one(ctx: Context, highAccuracy: Boolean, timeoutMs: Long): Location? {
        if (!available(ctx)) return null
        return try {
            val client = LocationServices.getFusedLocationProviderClient(ctx.applicationContext)
            val req = CurrentLocationRequest.Builder()
                .setPriority(if (highAccuracy) Priority.PRIORITY_HIGH_ACCURACY else Priority.PRIORITY_BALANCED_POWER_ACCURACY)
                .setDurationMillis(timeoutMs).setMaxUpdateAgeMillis(if (highAccuracy) 0L else 30_000L).build()
            val src = com.google.android.gms.tasks.CancellationTokenSource()
            withTimeoutOrNull(timeoutMs + 2_000) {
                suspendCancellableCoroutine<Location?> { cont ->
                    cont.invokeOnCancellation { src.cancel() }
                    client.getCurrentLocation(req, src.token).addOnSuccessListener { if (cont.isActive) cont.resume(it) }.addOnFailureListener { if (cont.isActive) cont.resume(null) }
                }
            }
        } catch (e: Throwable) { null }
    }

    /** Starts the repeated updates of the ACTIVE mode. Returns false when fused location is not there (use the platform provider then). */
    @SuppressLint("MissingPermission")
    fun start(ctx: Context, callback: LocationCallback, intervalMs: Long, minDistanceM: Float, highAccuracy: Boolean, looper: android.os.Looper): Boolean {
        if (!available(ctx)) return false
        return try {
            val req = LocationRequest.Builder(if (highAccuracy) Priority.PRIORITY_HIGH_ACCURACY else Priority.PRIORITY_BALANCED_POWER_ACCURACY, intervalMs)
                .setMinUpdateIntervalMillis(intervalMs / 2).setMinUpdateDistanceMeters(minDistanceM).setWaitForAccurateLocation(false).build()
            LocationServices.getFusedLocationProviderClient(ctx.applicationContext).requestLocationUpdates(req, callback, looper)
            true
        } catch (e: Throwable) { false }
    }

    fun stop(ctx: Context, callback: LocationCallback) {
        try { LocationServices.getFusedLocationProviderClient(ctx.applicationContext).removeLocationUpdates(callback) } catch (e: Throwable) { }
    }

    fun lastOf(r: LocationResult): Location? = r.lastLocation
}
