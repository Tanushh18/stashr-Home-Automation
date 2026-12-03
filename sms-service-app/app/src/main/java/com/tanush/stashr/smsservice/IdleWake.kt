package com.tanush.stashr.smsservice

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONObject

/**
 * The sleeping phone. When the service has had nothing to do for a while it stops itself and leaves one alarm behind. The alarm
 * fires about once a minute, makes one short request per server ("anything waiting?") and starts the service again only if
 * there is something to send. With nothing waiting that costs a second of network a minute and nothing else.
 */
object IdleWake {
    private fun pending(c: Context): PendingIntent = PendingIntent.getBroadcast(
        c, 8, Intent(c, IdleWakeReceiver::class.java),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    fun schedule(c: Context, delayMs: Long) {
        val am = c.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val at = System.currentTimeMillis() + delayMs
        // An exact alarm still fires in Doze (an inexact one can be held back for minutes); fall back where the user has not allowed it.
        val exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms()
        try {
            if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending(c))
            else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending(c))
        } catch (_: SecurityException) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending(c))
        }
    }

    fun cancel(c: Context) {
        (c.getSystemService(Context.ALARM_SERVICE) as AlarmManager).cancel(pending(c))
    }

    class Verdict(val work: Boolean, val wakeInSec: Long?)

    /** Asks every server whether anything is waiting for this phone. A server that does not answer counts as nothing waiting. */
    fun check(ctx: Context): Verdict {
        val id = Config.deviceId(ctx)
        val name = Config.deviceName()
        var work = false
        var wake: Long? = null
        for (svc in Config.SERVICES) {
            try {
                val r = GatewayHttp.call(ctx, svc, "GET", "/status", null, id, name, connectMs = 4000, readMs = 6000, refresh = false)
                if (r.code != 200) continue
                Config.prefs(ctx).edit().putString(Config.statusKey(svc), r.body).apply()
                val o = JSONObject(r.body)
                // A Stashr server without the SMS service has no "work" field: stay awake like before.
                if (!o.has("work")) work = true
                else {
                    if (o.optBoolean("work", false)) work = true
                    val w = o.optLong("wakeInSec", 0L)
                    if (!o.isNull("wakeInSec") && w > 0 && (wake == null || w < wake!!)) wake = w
                }
            } catch (_: Exception) {
                // Offline or the server is asleep: try again at the next alarm.
            }
        }
        return Verdict(work, wake)
    }
}

class IdleWakeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!Config.prefs(context).getBoolean(Config.KEY_ENABLED, false)) return
        val result = goAsync()
        Thread {
            var next: Long? = IdlePolicy.IDLE_CHECK_MS
            try {
                val verdict = IdleWake.check(context)
                if (verdict.work) {
                    try {
                        context.startForegroundService(Intent(context, GatewayService::class.java))
                        next = null   // the service is awake now and schedules the next sleep itself
                    } catch (_: Exception) {
                        // Background start refused (battery optimisation not disabled): try again at the next alarm.
                    }
                } else {
                    next = IdlePolicy.nextCheckMs(verdict.wakeInSec)
                }
            } catch (_: Exception) {
            } finally {
                next?.let { IdleWake.schedule(context, it) }
                result.finish()
            }
        }.start()
    }
}
