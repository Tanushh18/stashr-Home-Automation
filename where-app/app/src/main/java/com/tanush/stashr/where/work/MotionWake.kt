package com.tanush.stashr.where.work

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorManager
import android.hardware.TriggerEvent
import android.hardware.TriggerEventListener
import com.tanush.stashr.where.core.Logic
import com.tanush.stashr.where.core.Prefs

/**
 * The phone's "significant motion" sensor: a hardware trigger that costs almost nothing while the phone sits still, and wakes the app
 * once when it starts to travel (walking away, getting into a car). This is how the phone can stay quiet at home and at the office
 * (no location request at all) and still be noticed leaving within seconds. It is one-shot: it is armed again when the phone is IDLE.
 * A phone without the sensor simply keeps the timed checks and the Wi-Fi change.
 */
object MotionWake {
    private var armed = false
    private var appCtx: Context? = null

    private val listener = object : TriggerEventListener() {
        override fun onTrigger(event: TriggerEvent?) {
            armed = false
            val ctx = appCtx ?: return
            val prefs = Prefs(ctx)
            if (!prefs.linked) return
            prefs.movingUntil = System.currentTimeMillis() + Logic.MOVING_WINDOW_MS
            prefs.cost("motion")
            StatusService.retune()                 // close watch now
            Scheduler.motion(ctx)                  // and one real check, a few seconds from now
        }
    }

    /** Arms the trigger (once). Safe to call as often as wanted. */
    fun arm(ctx: Context) {
        if (armed) return
        try {
            val app = ctx.applicationContext
            val sm = app.getSystemService(Context.SENSOR_SERVICE) as? SensorManager ?: return
            val sensor = sm.getDefaultSensor(Sensor.TYPE_SIGNIFICANT_MOTION) ?: return
            appCtx = app
            armed = sm.requestTriggerSensor(listener, sensor)
        } catch (e: Exception) { /* no sensor: the timed checks still run */ }
    }

    fun cancel(ctx: Context) {
        if (!armed) return
        try {
            val sm = ctx.applicationContext.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
            sm?.getDefaultSensor(Sensor.TYPE_SIGNIFICANT_MOTION)?.let { sm.cancelTriggerSensor(listener, it) }
        } catch (e: Exception) { }
        armed = false
    }
}
