package com.tanush.stashr.hub.core

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.util.Log
import com.tanush.stashr.hub.voice.VoiceListener
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * Tablet mode: the tablet is used as a plain tablet. While it is on, nothing of Stashr runs here:
 *  - the hub service stops (no reports, no commands, no camera, no "Hey Jarvis", no local server, no update checks);
 *  - the floating Jarvis and the PIN cover are gone;
 *  - the Home button goes back to the tablet's own launcher (the dashboard, Stashr's Home activity, is disabled);
 *  - the server is told (POST /home/agent/standby): it shows the tablet offline without a "disconnected" alert and keeps every
 *    command, WhatsApp message, LinkedIn job and reminder waiting. Switching Stashr back on runs them.
 * Open "Stashr Hub" from the tablet's app list to switch it back on.
 */
object TabletMode {
    private const val TAG = "StashrTabletMode"
    /** The dashboard is the Home activity: disabling it hands the Home button to the tablet's own launcher (no new Home pick after this update). */
    private const val HOME_ALIAS = "com.tanush.stashr.hub.ui.DashboardActivity"

    fun on(ctx: Context): Boolean = Prefs(ctx).tabletMode

    /** Stashr off: a normal tablet. */
    fun enter(ctx: Context) {
        val c = ctx.applicationContext
        val prefs = Prefs(c)
        prefs.tabletMode = true
        prefs.standbyResumePending = false
        VoiceListener.stop()
        com.tanush.stashr.hub.ui.JarvisBubble.onFront()
        PinGate.lock()
        try { c.stopService(Intent(c, HubService::class.java)) } catch (e: Exception) { }
        setHome(c, false)
        tellServer(c, true)
    }

    /** Stashr on again: the hub service starts, its first call tells the server, and the queued work arrives with the next report. */
    fun exit(ctx: Context) {
        val c = ctx.applicationContext
        val prefs = Prefs(c)
        prefs.tabletMode = false
        prefs.standbyResumePending = true
        setHome(c, true)
        HubService.start(c)
    }

    /** Called by the hub service before its first report after tablet mode: the server restarts the clock of everything waiting. */
    fun resumeOnServer(ctx: Context) {
        val prefs = Prefs(ctx)
        if (!prefs.standbyResumePending) return
        try { Api(ctx).post("/home/agent/standby", JSONObject().put("on", false)); prefs.standbyResumePending = false }
        catch (e: Exception) { Log.w(TAG, "standby off not sent yet: ${e.message}") }
    }

    private fun tellServer(c: Context, on: Boolean) = thread(name = "stashr-standby") {
        for (attempt in 1..5) {
            if (Prefs(c).tabletMode != on) return@thread
            try { Api(c).post("/home/agent/standby", JSONObject().put("on", on)); return@thread }
            catch (e: ApiError) { if (e.status in 400..499) return@thread }
            catch (e: Exception) { }
            try { Thread.sleep(attempt * 5_000L) } catch (e: InterruptedException) { return@thread }
        }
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
