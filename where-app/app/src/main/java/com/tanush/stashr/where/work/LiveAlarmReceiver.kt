package com.tanush.stashr.where.work

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.tanush.stashr.where.core.Prefs

/** The backup trigger for live mode: only does something while the last answer said a TV is showing the live map. */
class LiveAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val prefs = Prefs(context)
        if (!prefs.linked) return
        if (prefs.live) Scheduler.liveNow(context)
        else if (prefs.state == "coming") Scheduler.wake(context)       // heading home: the scheduled check did not run on time (Doze): run it now
    }
}
