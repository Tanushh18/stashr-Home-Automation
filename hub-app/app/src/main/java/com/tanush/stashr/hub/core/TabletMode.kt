package com.tanush.stashr.hub.core

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.util.Log
import com.tanush.stashr.hub.voice.VoiceListener
import org.json.JSONObject

/**
 * Tablet mode: camera, voice, Wi-Fi scans, local server and automation stop.
 * A tiny foreground control loop remains so a web request can switch Stashr back on; it sends no battery, location or Wi-Fi data.
 * The floating Jarvis and PIN cover are gone and the Home button goes back to the tablet's own launcher.
 * All queued work waits on the server. Open "Stashr Hub" from the app list to switch it back on manually.
 */
object TabletMode {
    private const val TAG = "StashrTabletMode"
    /** The dashboard is the Home activity: disabling it hands the Home button to the tablet's own launcher (no new Home pick after this update). */
    private const val HOME_ALIAS = "com.tanush.stashr.hub.ui.DashboardActivity"

    fun on(ctx: Context): Boolean = Prefs(ctx).tabletMode

    /** Stashr off: keep only the low-data remote-control loop alive. */
    fun enter(ctx: Context) {
        val c = ctx.applicationContext
        val prefs = Prefs(c)
        prefs.tabletMode = true
        prefs.standbyResumePending = true
        VoiceListener.stop()
        com.tanush.stashr.hub.ui.JarvisBubble.onFront()
        PinGate.lock()
        setHome(c, false)
        HubService.start(c)
    }

    /** Stashr on again: the control loop switches back to the full hub and queued work resumes. */
    fun exit(ctx: Context) {
        val c = ctx.applicationContext
        val prefs = Prefs(c)
        prefs.tabletMode = false
        prefs.standbyResumePending = true
        setHome(c, true)
        HubService.start(c)
    }

    /** Syncs the local switch position; the pending flag remains set after network errors so it can retry. */
    fun resumeOnServer(ctx: Context) {
        val prefs = Prefs(ctx)
        if (!prefs.standbyResumePending) return
        val desired = prefs.tabletMode
        try {
            Api(ctx).post("/home/agent/standby", JSONObject().put("on", desired))
            prefs.standbyResumePending = false
        } catch (e: ApiError) {
            if (e.status in 400..499) prefs.standbyResumePending = false
            else Log.w(TAG, "tablet mode update not sent yet: ${e.message}")
        } catch (e: Exception) {
            Log.w(TAG, "tablet mode update not sent yet: ${e.message}")
        }
    }

    /** Applies a server-requested mode change without restarting the control service that received it. */
    fun applyRemoteStandby(ctx: Context) {
        val c = ctx.applicationContext
        Prefs(c).apply { tabletMode = true; standbyResumePending = false }
        VoiceListener.stop()
        com.tanush.stashr.hub.ui.JarvisBubble.onFront()
        PinGate.lock()
        setHome(c, false)
    }

    fun applyRemoteExit(ctx: Context) {
        val c = ctx.applicationContext
        Prefs(ctx).apply { tabletMode = false; standbyResumePending = false }
        setHome(c, true)
    }

    /** Stashr as the Home app (the dashboard alias) or not: off hands the Home button back to the tablet's own launcher. */
    private fun setHome(c: Context, enabled: Boolean) {
        try {
            c.packageManager.setComponentEnabledSetting(ComponentName(c.packageName, HOME_ALIAS),
                if (enabled) PackageManager.COMPONENT_ENABLED_STATE_DEFAULT else PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                PackageManager.DONT_KILL_APP)
        } catch (e: Exception) { Log.w(TAG, "home switch failed: ${e.message}") }
    }

    /** Opens the tablet's own home screen (the launcher Stashr replaced). */
    fun goHome(ctx: Context) {
        try { ctx.startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) { }
    }
}
