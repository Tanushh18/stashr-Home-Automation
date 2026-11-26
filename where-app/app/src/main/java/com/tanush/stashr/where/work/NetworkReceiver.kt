package com.tanush.stashr.where.work

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.tanush.stashr.where.core.Prefs

/**
 * The phone joined or left a Wi-Fi network: ask for a fresh location soon (see [Scheduler.registerWifi]). Any connection coming back
 * (mobile data too) sends what was kept offline (see [Scheduler.registerAnyNetwork]).
 */
class NetworkReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (!Prefs(ctx).linked) return
        if (intent.getBooleanExtra("any", false)) Scheduler.networkBack(ctx) else Scheduler.wifiChanged(ctx)
    }
}
