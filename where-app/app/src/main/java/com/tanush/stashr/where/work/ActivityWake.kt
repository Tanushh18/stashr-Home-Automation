package com.tanush.stashr.where.work

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import com.google.android.gms.location.ActivityRecognition
import com.google.android.gms.location.ActivityTransition
import com.google.android.gms.location.ActivityTransitionRequest
import com.google.android.gms.location.ActivityTransitionResult
import com.google.android.gms.location.DetectedActivity
import com.tanush.stashr.where.core.Logic
import com.tanush.stashr.where.core.Prefs

/**
 * What the phone is doing (still, walking, driving), worked out by Android from its motion sensors with almost no battery, as the
 * big map apps do. Driving keeps the close watch on, still switches it off at once, so the phone makes no location request of its own
 * while it rests. Needs the "Physical activity" permission and Google Play services; without them the motion sensor and the clock decide.
 */
object ActivityWake {
    private fun pending(ctx: Context): PendingIntent =
        PendingIntent.getBroadcast(ctx, 41, Intent(ctx, ActivityReceiver::class.java).setPackage(ctx.packageName), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)

    fun permitted(ctx: Context) = Build.VERSION.SDK_INT < 29 || ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACTIVITY_RECOGNITION) == PackageManager.PERMISSION_GRANTED

    /** Maps what Android detected to our three words. */
    fun word(type: Int): String? = when (type) {
        DetectedActivity.IN_VEHICLE -> Logic.ACT_DRIVE
        DetectedActivity.ON_BICYCLE -> Logic.ACT_BIKE
        DetectedActivity.WALKING, DetectedActivity.RUNNING, DetectedActivity.ON_FOOT -> Logic.ACT_WALK
        DetectedActivity.STILL -> Logic.ACT_STILL
        else -> null
    }

    @SuppressLint("MissingPermission")
    fun register(ctx: Context) {
        val app = ctx.applicationContext
        if (!Prefs(app).linked || !permitted(app) || !PlayLoc.available(app)) return
        try {
            val types = listOf(DetectedActivity.IN_VEHICLE, DetectedActivity.ON_BICYCLE, DetectedActivity.WALKING, DetectedActivity.RUNNING, DetectedActivity.STILL)
            val req = ActivityTransitionRequest(types.map { ActivityTransition.Builder().setActivityType(it).setActivityTransition(ActivityTransition.ACTIVITY_TRANSITION_ENTER).build() })
            ActivityRecognition.getClient(app).requestActivityTransitionUpdates(req, pending(app))
        } catch (e: Throwable) { /* the motion sensor still wakes the phone */ }
    }

    fun unregister(ctx: Context) {
        try { ActivityRecognition.getClient(ctx.applicationContext).removeActivityTransitionUpdates(pending(ctx.applicationContext)) } catch (e: Throwable) { }
    }
}

class ActivityReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val prefs = Prefs(ctx)
        if (!prefs.linked || !ActivityTransitionResult.hasResult(intent)) return
        val ev = ActivityTransitionResult.extractResult(intent)?.transitionEvents?.lastOrNull() ?: return
        val w = ActivityWake.word(ev.activityType) ?: return
        val before = prefs.activity
        prefs.activity = w
        val now = System.currentTimeMillis()
        when (w) {
            Logic.ACT_DRIVE, Logic.ACT_BIKE -> prefs.movingUntil = now + 30 * 60_000L
            Logic.ACT_WALK -> prefs.movingUntil = maxOf(prefs.movingUntil, now + 15 * 60_000L)
            Logic.ACT_STILL -> prefs.movingUntil = 0L
        }
        prefs.cost("activity")
        StatusService.retune()
        // It started to drive: one real check now so a trip is seen at its start. It stopped: one more, so the parking spot is known.
        if (w != before && (w == Logic.ACT_DRIVE || w == Logic.ACT_BIKE || w == Logic.ACT_WALK || w == Logic.ACT_STILL)) Scheduler.geo(ctx)
    }
}
