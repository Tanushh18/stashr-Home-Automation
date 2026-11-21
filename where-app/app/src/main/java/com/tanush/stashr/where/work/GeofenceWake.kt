package com.tanush.stashr.where.work

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingClient
import com.google.android.gms.location.GeofencingEvent
import com.google.android.gms.location.GeofencingRequest
import com.google.android.gms.location.LocationServices
import com.tanush.stashr.where.core.Logic
import com.tanush.stashr.where.core.Prefs

/**
 * Home, watched by Android itself (the same way the big family-location apps do it): two circles around home, an inner one (home) and an
 * outer one two kilometres wide (near). Android notices the crossings with almost no battery while this app sleeps, and wakes it:
 *   leaving home         -> a real check at once and a close watch for 10 minutes
 *   entering "near"      -> a close watch (heading home), a real check at once
 *   entering home        -> a real check at once (the arrival), and the close watch ends
 * Registered again only when home changes or after a restart. Without Google Play services nothing happens here and the motion sensor,
 * the Wi-Fi change and the timed checks do the job as before.
 */
object GeofenceWake {
    private const val HOME = "home"
    private const val NEAR = "near"
    const val NEAR_RADIUS_M = 2000f

    private fun pending(ctx: Context): PendingIntent =
        PendingIntent.getBroadcast(ctx, 31, Intent(ctx, GeofenceReceiver::class.java).setPackage(ctx.packageName), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)

    /** A geofence is reliable from about 150 m: a smaller home circle is watched at 150 m, and the server's own circle still decides "home". */
    fun radiusFor(serverRadius: Int): Float = serverRadius.coerceIn(150, 500).toFloat()

    @SuppressLint("MissingPermission")
    fun sync(ctx: Context) {
        val app = ctx.applicationContext
        val prefs = Prefs(app)
        if (!prefs.linked || !Locator.hasPermission(app) || !PlayLoc.available(app)) return
        if (prefs.homeLat.isNaN() || prefs.homeLon.isNaN()) return
        val key = "%.5f,%.5f,%d".format(java.util.Locale.US, prefs.homeLat, prefs.homeLon, prefs.homeRadius)
        if (key == prefs.geoKey) return
        try {
            val client: GeofencingClient = LocationServices.getGeofencingClient(app)
            fun fence(id: String, r: Float) = Geofence.Builder().setRequestId(id).setCircularRegion(prefs.homeLat, prefs.homeLon, r)
                .setExpirationDuration(Geofence.NEVER_EXPIRE).setTransitionTypes(Geofence.GEOFENCE_TRANSITION_ENTER or Geofence.GEOFENCE_TRANSITION_EXIT)
                .setNotificationResponsiveness(30_000).build()
            val req = GeofencingRequest.Builder().setInitialTrigger(0).addGeofence(fence(HOME, radiusFor(prefs.homeRadius))).addGeofence(fence(NEAR, NEAR_RADIUS_M)).build()
            client.removeGeofences(pending(app))
            client.addGeofences(req, pending(app)).addOnSuccessListener { prefs.geoKey = key }
        } catch (e: Throwable) { /* the other triggers still run */ }
    }

    fun clear(ctx: Context) {
        try { LocationServices.getGeofencingClient(ctx.applicationContext).removeGeofences(pending(ctx.applicationContext)) } catch (e: Throwable) { }
        Prefs(ctx).geoKey = ""
    }
}

class GeofenceReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val prefs = Prefs(ctx)
        if (!prefs.linked) return
        val ev = GeofencingEvent.fromIntent(intent) ?: return
        if (ev.hasError()) return
        val ids = ev.triggeringGeofences?.map { it.requestId } ?: return
        val now = System.currentTimeMillis()
        when (ev.geofenceTransition) {
            Geofence.GEOFENCE_TRANSITION_EXIT -> if ("home" in ids) {
                prefs.activity = ""                                           // it is going somewhere: the still-flag no longer holds
                prefs.movingUntil = now + Logic.MOVING_WINDOW_MS
            }
            Geofence.GEOFENCE_TRANSITION_ENTER -> {
                if ("near" in ids) prefs.movingUntil = now + 15 * 60_000L
                if ("home" in ids) prefs.movingUntil = 0L
            }
            else -> return
        }
        prefs.cost("geo")
        StatusService.retune()
        Scheduler.geo(ctx)
    }
}
