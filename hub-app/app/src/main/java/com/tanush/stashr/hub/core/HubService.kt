package com.tanush.stashr.hub.core

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.util.Log
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.PowerManager
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import com.tanush.stashr.hub.BuildConfig
import com.tanush.stashr.hub.R
import com.tanush.stashr.hub.camera.CameraWatch
import com.tanush.stashr.hub.local.LocalMode
import com.tanush.stashr.hub.local.LocalServer
import com.tanush.stashr.hub.local.MediaQueue
import com.tanush.stashr.hub.net.LanScanner
import com.tanush.stashr.hub.net.ScanResult
import com.tanush.stashr.hub.net.SpeedResult
import com.tanush.stashr.hub.net.SpeedTest
import com.tanush.stashr.hub.net.WakeOnLan
import com.tanush.stashr.hub.ui.DashboardActivity
import com.tanush.stashr.hub.ui.SlideshowActivity
import com.tanush.stashr.hub.update.Updater
import com.tanush.stashr.hub.voice.Music
import com.tanush.stashr.hub.voice.VoiceListener
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject

/**
 * The home tablet's always-on part. Every minute it scans the Wi-Fi, reports to Stashr and runs the commands that
 * come back (Wi-Fi scan, speed test, Wake-on-LAN, music, camera, slideshow, update check). It also runs the camera
 * watch and the "Hey Stashr" listener, which need a foreground service to keep working with the screen off.
 */
class HubService : LifecycleService() {
    private val wake = Channel<Unit>(Channel.CONFLATED)
    private var lastScan: ScanResult? = null
    private var lastPortsAt = 0L
    private var lastSpeed: SpeedResult? = null
    private var lastSpeedAt = 0L
    private var lastUpdateCheck = 0L
    private val acks = JSONArray()
    /** How many answers went out in the report that is in flight; only those are dropped when the server confirms, so an answer that arrives meanwhile is kept for the next report. */
    @Volatile private var acksInFlight = 0
    /**
     * Commands received in the last 20 minutes (id -> when). Every report lists them ("got"): a command the server marked sent but
     * whose answer never arrived here (the report timed out) is not listed, so the server sends it again; one sent twice runs once.
     */
    private val received = LinkedHashMap<String, Long>()
    private fun firstTime(id: String): Boolean = synchronized(received) {
        val now = System.currentTimeMillis()
        received.entries.removeAll { now - it.value > 20 * 60_000L }
        if (id.isEmpty() || received.containsKey(id)) false else { received[id] = now; true }
    }
    private fun receivedIds(): JSONArray = synchronized(received) { JSONArray(received.keys.toList()) }
    private var wakeLock: PowerManager.WakeLock? = null
    private var controlWakeLock: PowerManager.WakeLock? = null
    private var firstFailAt = 0L
    private var lastDashboardAt = 0L
    private var lastScanAt = 0L
    /** Syncing was paused from the website: only a tiny "are we back on?" report goes out, every 2 minutes. */
    @Volatile private var paused = false

    override fun onCreate() {
        super.onCreate()
        running = this
        stopped = true
        startInForeground(Prefs(this).tabletMode)
        if (!Prefs(this).tabletMode) startActiveComponents() else startControlPolling()
        lifecycleScope.launch { loop() }
        // Watchdog: Android drops the Accessibility service after a crash or update; reconnect it within a minute (needs the one-time WRITE_SECURE_SETTINGS grant).
        // Night brightness: 0 from 23:00 to 06:30 whatever the tablet is doing, checked every 20 seconds.
        NightBrightness.watch(this)
        lifecycleScope.launch { while (true) { NightBrightness.enforce(this@HubService); delay(5_000L) } }
        lifecycleScope.launch {
            delay(45_000L)
            while (true) {
                try { com.tanush.stashr.hub.whatsapp.AccessibilityHeal.ensure(this@HubService) } catch (_: Throwable) { }
                delay(60_000L)
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        wake.trySend(Unit)
        return START_STICKY
    }

    private val powerReceiver = object : android.content.BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) { wake.trySend(Unit) }
    }

    private val screenReceiver = object : android.content.BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) { if (i.action == Intent.ACTION_SCREEN_OFF) PinGate.lock(); VoiceListener.screen(c, i.action == Intent.ACTION_SCREEN_ON) }
    }

    private var stopped = false

    /** Full tablet features; never started while the device is in the user's plain-tablet mode. */
    private fun startActiveComponents() {
        if (!stopped) return
        stopped = false
        wakeLock = getSystemService(PowerManager::class.java)?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "stashr:hub")?.apply { setReferenceCounted(false); acquire() }
        val powerFilter = android.content.IntentFilter().apply { addAction(Intent.ACTION_POWER_CONNECTED); addAction(Intent.ACTION_POWER_DISCONNECTED) }
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(powerReceiver, powerFilter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(powerReceiver, powerFilter)
        }
        if (!com.tanush.stashr.hub.BuildConfig.FRIEND) CameraWatch.start(this)
        val screenFilter = android.content.IntentFilter().apply { addAction(Intent.ACTION_SCREEN_ON); addAction(Intent.ACTION_SCREEN_OFF) }
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(screenReceiver, screenFilter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(screenReceiver, screenFilter)
        }
        VoiceListener.screen(this, getSystemService(PowerManager::class.java)?.isInteractive != false)
        if (com.tanush.stashr.hub.BuildConfig.FRIEND) return
        VoiceListener.start(this)
        LocalServer.ensureStarted(this)
    }

    /** Keeps CPU time for the small control poll; no sensors or scans run in this mode. */
    private fun startControlPolling() {
        if (controlWakeLock?.isHeld == true) return
        controlWakeLock = getSystemService(PowerManager::class.java)
            ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "stashr:tablet-control")
            ?.apply { setReferenceCounted(false); acquire() }
    }

    private fun stopControlPolling() {
        try { if (controlWakeLock?.isHeld == true) controlWakeLock?.release() } catch (e: Exception) { }
        controlWakeLock = null
    }

    /** Stops every active feature before entering remote-control-only standby. */
    private fun stopActiveComponents() {
        if (stopped) return
        try { unregisterReceiver(powerReceiver) } catch (e: Exception) { }
        try { unregisterReceiver(screenReceiver) } catch (e: Exception) { }
        CameraWatch.stop()
        VoiceListener.stop()
        LocalServer.stop()
        try { wakeLock?.release() } catch (e: Exception) { }
        wakeLock = null
        stopped = true
    }

    override fun onDestroy() {
        if (!stopped) stopActiveComponents()
        stopControlPolling()
        running = null
        super.onDestroy()
    }

    private fun startInForeground(standby: Boolean = Prefs(this).tabletMode) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Stashr Hub", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, DashboardActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val n = Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(if (standby) "Stashr tablet control is active" else "Stashr Hub is looking after your home")
            .setContentText(if (standby) "Waiting for a remote Stashr ON command" else "Wi-Fi, camera and voice")
            .setContentIntent(open).setOngoing(true).build()
        if (Build.VERSION.SDK_INT >= 29) {
            var types = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
            if (!standby && Build.VERSION.SDK_INT >= 30) {
                if (granted(android.Manifest.permission.CAMERA)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
                if (granted(android.Manifest.permission.RECORD_AUDIO)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            }
            startForeground(NOTE_ID, n, types)
        } else startForeground(NOTE_ID, n)
    }

    private fun granted(p: String) = ContextCompat.checkSelfPermission(this, p) == android.content.pm.PackageManager.PERMISSION_GRANTED

    private suspend fun loop() {
        val api = Api(this)
        while (true) {
            try {
                if (!Prefs(this).paired) { stopSelf(); return }
                if (Prefs(this).tabletMode) {
                    if (!stopped) { stopActiveComponents(); startInForeground(true) }
                    startControlPolling()
                    withContext(Dispatchers.IO) { TabletMode.resumeOnServer(this@HubService) }
                    if (Prefs(this).standbyResumePending) {
                        // Keep the local OFF choice authoritative until the server confirms it.
                        withTimeoutOrNull(15_000L) { wake.receive() }
                        continue
                    }
                    val control = withContext(Dispatchers.IO) { api.tabletControl() }
                    lastReport = System.currentTimeMillis()
                    lastError = ""
                    Health.success("tablet-control")
                    if (!control.optBoolean("standby", true)) {
                        stopControlPolling()
                        TabletMode.applyRemoteExit(this@HubService)
                        startInForeground(false)
                    } else {
                        // Poll only every 15 seconds while Stashr is off; never spin the control endpoint.
                        withTimeoutOrNull(15_000L) { wake.receive() }
                    }
                    continue
                }
                withContext(Dispatchers.IO) { TabletMode.resumeOnServer(this@HubService) }
                if (Prefs(this).standbyResumePending) {
                    // Retry the local ON request before the server is allowed to put the tablet back into standby.
                    startControlPolling()
                    withTimeoutOrNull(15_000L) { wake.receive() }
                    continue
                }
                stopControlPolling()
                if (stopped) { startActiveComponents(); startInForeground(false) }
                val now = System.currentTimeMillis()
                if (paused) {
                    val r = withContext(Dispatchers.IO) { api.report(JSONObject().put("status", JSONObject().put("agent", "stashr-hub"))) }
                    paused = r.optBoolean("paused", false)
                    lastError = if (paused) "Syncing is paused from the Stashr website" else ""
                    if (paused) { withTimeoutOrNull(120_000) { wake.receive() }; continue }
                }
                // Battery saver: on battery the full Wi-Fi sweep, the port scan and the speed test are spaced out. The report still
                // goes every minute (Stashr marks the tablet offline after 150 s of silence) and carries the last scan.
                val saving = Power.saving(this)
                val withPorts = now - lastPortsAt > (if (saving) 2 * 3600_000L else 30 * 60_000L)
                if (!com.tanush.stashr.hub.BuildConfig.FRIEND && (lastScan == null || now - lastScanAt >= Power.scanEveryMs(this))) {
                    lastScan = withContext(Dispatchers.IO) { LanScanner.scan(this@HubService, withPorts) }
                    lastScanAt = now
                    if (withPorts) lastPortsAt = now
                    lastScan?.let { LocalMode.onScan(this@HubService, it) }
                }
                if (now - lastSpeedAt > (if (saving) 6 * 3600_000L else 60 * 60_000L)) runSpeedTest()
                if (!com.tanush.stashr.hub.BuildConfig.FRIEND && now - lastUpdateCheck > 6 * 3600_000) { lastUpdateCheck = now; lifecycleScope.launch { Updater.check(this@HubService, manual = false) } }
                val report = buildReport()
                val sentEvents = report.optJSONArray("localEvents")?.length() ?: 0
                val res = withContext(Dispatchers.IO) { api.report(report) }
                if (res.optBoolean("standby", false)) {
                    TabletMode.applyRemoteStandby(this@HubService)
                    continue
                }
                if (res.optBoolean("paused", false)) {
                    // Paused from the website: stop scanning and reporting until it is switched back on (checked every 2 minutes).
                    paused = true; lastError = "Syncing is paused from the Stashr website"
                    withTimeoutOrNull(120_000) { wake.receive() }
                    continue
                }
                synchronized(acks) { var n = acksInFlight; while (n-- > 0 && acks.length() > 0) acks.remove(0); acksInFlight = 0 }
                // The server answered: local mode ends, what happened meanwhile is handed over.
                firstFailAt = 0L
                if (sentEvents > 0) LocalMode.eventsSent(this@HubService, sentEvents)
                res.optJSONObject("local")?.optString("key")?.takeIf { it.length >= 16 }?.let { if (Prefs(this).localKey != it) Prefs(this).localKey = it; LocalServer.ensureStarted(this) }
                if (LocalMode.offline) { LocalMode.setOffline(this, false); lifecycleScope.launch(Dispatchers.IO) { MediaQueue.flush(this@HubService) } }
                else if (now - lastDashboardAt > (if (saving) 15 * 60_000L else 5 * 60_000L)) { lastDashboardAt = now; withContext(Dispatchers.IO) { try { LocalMode.saveDashboard(this@HubService, api.dashboard().toString()); MediaQueue.flush(this@HubService) } catch (e: Exception) { } } }
                lastReport = now
                lastError = ""
                Health.success("report")
                // The Jarvis master switch: off stops the "Hey Jarvis" listening, on starts it again (as before, if voice is on).
                res.optJSONObject("jarvis")?.takeIf { it.has("enabled") }?.optBoolean("enabled", true)?.let { on ->
                    val prefs = Prefs(this)
                    if (prefs.jarvisOn != on) { prefs.jarvisOn = on; if (on) VoiceListener.start(this) else VoiceListener.stop() }
                }
                // Who is home: the tablet PIN in AUTO follows the owner's phone (core/PinGate.kt).
                PinGate.onPresence(this, res.optJSONArray("presence"))?.let { Log.i(TAG, "PIN auto: $it") }
                val cmds = res.optJSONArray("commands") ?: JSONArray()
                for (i in 0 until cmds.length()) {
                    val c = cmds.getJSONObject(i)
                    if (firstTime(c.optString("id"))) { Log.i(TAG, "command ${c.optString("type")} ${c.optString("id")}"); handle(c) }
                    else Log.i(TAG, "command ${c.optString("type")} ${c.optString("id")} already received, not run again")
                }
            } catch (e: ApiError) {
                lastError = e.message ?: "Server error"
                Health.noteStreak("report", "Report to Stashr failed 3 times in a row: $lastError")
                if (e.status == 401) { Prefs(this).forget(); stopSelf(); return }
                if (e.status >= 500) serverDown()
            } catch (e: Exception) {
                lastError = e.message ?: e.javaClass.simpleName
                Health.noteStreak("report", "Report to Stashr failed 3 times in a row: $lastError")
                if (e is java.io.IOException) serverDown()
            }
            withTimeoutOrNull(if (Prefs(this).tabletMode) 15_000L else Power.reportEveryMs(this)) { wake.receive() }
        }
    }

    /** The server did not answer: after 90 seconds of that in a row the tablet switches to local mode. */
    private fun serverDown() {
        val now = System.currentTimeMillis()
        if (firstFailAt == 0L) firstFailAt = now
        if (now - firstFailAt >= 90_000) LocalMode.setOffline(this, true)
    }

    private suspend fun runSpeedTest() {
        lastSpeedAt = System.currentTimeMillis()
        lastSpeed = try { withContext(Dispatchers.IO) { SpeedTest.run() } } catch (e: Exception) { lastSpeed }
    }

    private fun buildReport(): JSONObject {
        val scan = lastScan
        val bat = DeviceInfo.battery(this)
        val status = JSONObject()
            .put("agent", "stashr-hub").put("version", BuildConfig.VERSION_NAME).put("versionCode", BuildConfig.VERSION_CODE)
            .put("model", DeviceInfo.model())
            .put("battery", JSONObject().put("pct", bat.opt("pct")).put("charging", bat.optBoolean("charging")))
            .put("wifi", JSONObject().put("rssi", DeviceInfo.wifiRssi(this)).put("ip", DeviceInfo.localIp()).put("bssid", DeviceInfo.wifiBssid(this)))
            .put("camera", CameraWatch.status())
            .put("voice", VoiceListener.status())
            .put("updateWaiting", Updater.waiting)
            .put("health", Health.collect(this))
        if (scan != null) {
            status.put("scan", JSONObject().put("at", System.currentTimeMillis()).put("ms", scan.ms).put("subnet", scan.subnet))
            status.put("lan", scan.toJson())
        }
        lastSpeed?.let { status.put("speed", it.toJson()) }
        val body = JSONObject().put("status", status).put("got", receivedIds())
        val ev = LocalMode.pendingEvents(this)
        if (ev.length() > 0) body.put("localEvents", ev)
        synchronized(acks) { acksInFlight = acks.length(); if (acks.length() > 0) body.put("acks", JSONArray(acks.toString())) }
        return body
    }

    private fun ack(id: String, ok: Boolean, message: String) = synchronized(acks) { acks.put(JSONObject().put("id", id).put("ok", ok).put("message", message.take(200))) }

    /** A company form just ended: report now, and again while the server picks the next one, instead of waiting for the next tick. */
    private fun askForNext() {
        lifecycleScope.launch { for (wait in listOf(0L, 4_000L, 8_000L, 16_000L)) { delay(wait); wake.trySend(Unit) } }
    }

    /** One command from the server. Each answers with an ack on the next report. */
    /**
     * A LinkedIn run on its own thread with a hard limit: whatever it gets stuck on (a blocking call no timeout reaches), after
     * 9.5 minutes it is answered as failed (before the server gives up on the command at 10, so the answer still counts) and the tablet is freed for the next job, WhatsApp and reminders. One stuck form once
     * held every later job (they were taken but never run).
     */
    /** LinkedIn runs on a thread of its own: nothing it waits on can stall the hub's main thread (commands, WhatsApp, reminders). */
    private val linkedInThread by lazy { java.util.concurrent.Executors.newSingleThreadExecutor { r -> Thread(r, "stashr-linkedin") }.asCoroutineDispatcher() }

    private suspend fun linkedInGuarded(run: suspend () -> String): String {
        val job = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + linkedInThread).async { run() }
        val r = kotlinx.coroutines.withTimeoutOrNull(1_140_000L) { job.await() }
        if (r != null) return r
        job.cancel()
        com.tanush.stashr.hub.core.TabletLock.releaseLinkedIn()
        try { startActivity(Intent(this, com.tanush.stashr.hub.ui.DashboardActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) { }
        return "failed: The run did not finish in 19 minutes and was stopped"
    }

    private fun handle(c: JSONObject) {
        val id = c.optString("id"); val args = c.optJSONObject("args") ?: JSONObject()
        // Work from the server (WhatsApp sends, LinkedIn/Naukri applies, anything else) is never stopped by the tablet's PIN.
        val type0 = c.optString("type")
        if (type0 != "pin_lock" && type0 != "pin_mode") PinGate.serverCommand(if (Regex("^(li|nk|naukri|linkedin)|apply|form").containsMatchIn(type0)) 12 * 60_000L else 3 * 60_000L)
        lifecycleScope.launch {
            try {
                val msg: String = when (c.optString("type")) {
                    "scan_now" -> { wake.trySend(Unit); "Scanning" }
                    "wifi_motion_test" -> WifiProbe.run(this@HubService)
                    "speed_test" -> { runSpeedTest(); wake.trySend(Unit); lastSpeed?.let { "${it.down} Mbit/s down, ${it.up} up" } ?: "Speed test failed" }
                    "check_update" -> Updater.check(this@HubService, manual = true)
                    "wake" -> withContext(Dispatchers.IO) { WakeOnLan.send(this@HubService, args.optString("mac")) }
                    "play_music" -> Music.play(this@HubService, args.optString("query"))
                    "media" -> com.tanush.stashr.hub.core.TabletActions.media(this@HubService, args.optString("action"))
                    "open_app" -> withContext(Dispatchers.Main) { AppLauncher.open(this@HubService, args.optString("app")) }
                    "pin_clear" -> { PinGate.clear(this@HubService); "The tablet PIN is removed" }
                    "pin_lock" -> { if (PinGate.hasPin(this@HubService) && PinGate.mode(this@HubService) == PinGate.MODE_OFF) PinGate.setMode(this@HubService, PinGate.MODE_ON); PinGate.lock(); "Tablet locked" }
                    "pin_mode" -> { if (!PinGate.hasPin(this@HubService)) throw IllegalStateException("No PIN is set on the tablet yet"); PinGate.setMode(this@HubService, args.optString("mode")); "PIN ${args.optString("mode")}" }
                    "camera" -> when (args.optString("action")) {
                        "arm" -> { CameraWatch.arm(); "Watching for movement" }
                        "disarm" -> { CameraWatch.disarm(); "Camera alerts off" }
                        "snapshot" -> { CameraWatch.snapshot(); "Taking a photo" }
                        "clip" -> { CameraWatch.clip(); "Recording a clip" }
                        "live" -> { CameraWatch.live(120); "Live view for 2 minutes" }
                        else -> throw IllegalArgumentException("Unknown camera action")
                    }
                    "slideshow" -> {
                        if (args.optString("action") == "stop") sendBroadcast(Intent(SlideshowActivity.ACTION_STOP).setPackage(packageName))
                        else startActivity(Intent(this@HubService, SlideshowActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                        "Slideshow ${args.optString("action")}"
                    }
                    "screen_off" -> ScreenGuard.lockNow()
                    "send_wa" -> com.tanush.stashr.hub.whatsapp.WaLeadSender.send(this@HubService, args)
                    "send_whatsapp" -> com.tanush.stashr.hub.whatsapp.WhatsAppSender.send(this@HubService, args.optString("group"), args.optString("text"))
                    "li_search" -> linkedInGuarded { com.tanush.stashr.hub.linkedin.LinkedInRunner.search(this@HubService, args, com.tanush.stashr.hub.linkedin.ApiBackend(Api(this@HubService))) }
                    "li_apply" -> linkedInGuarded { com.tanush.stashr.hub.linkedin.LinkedInRunner.apply(this@HubService, args, com.tanush.stashr.hub.linkedin.ApiBackend(Api(this@HubService))) }
                    "nk_search" -> linkedInGuarded { com.tanush.stashr.hub.linkedin.NaukriRunner.search(this@HubService, args, com.tanush.stashr.hub.linkedin.ApiBackend(Api(this@HubService))) }
                    "nk_apply" -> linkedInGuarded { com.tanush.stashr.hub.linkedin.NaukriRunner.apply(this@HubService, args, com.tanush.stashr.hub.linkedin.ApiBackend(Api(this@HubService))) }
                    "job_apply" -> linkedInGuarded { com.tanush.stashr.hub.jobs.JobFormRunner.apply(this@HubService, args, Api(this@HubService)) }
                    "visual_form_test" -> linkedInGuarded { com.tanush.stashr.hub.formagent.VisualFormRunner.run(this@HubService, args, Api(this@HubService)) }
                    "announce" -> {
                        val text = args.optString("text").trim().take(200)
                        if (text.isEmpty()) throw IllegalArgumentException("Nothing to show")
                        com.tanush.stashr.hub.ui.AnnounceActivity.show(this@HubService, text, args.optBoolean("speak", true), args.optBoolean("urgent", false))
                        "Shown"
                    }
                    "show_room" -> {
                        startActivity(Intent(this@HubService, com.tanush.stashr.hub.ui.RoomModelActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
                        "Showing the room model"
                    }
                    "show_map" -> {
                        startActivity(Intent(this@HubService, com.tanush.stashr.hub.ui.MapActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
                        "Showing the house map"
                    }
                    "show_today" -> {
                        startActivity(Intent(this@HubService, com.tanush.stashr.hub.ui.TodayActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
                        "Showing today's updates"
                    }
                    else -> throw IllegalArgumentException("This app version does not know “${c.optString("type")}”")
                }
                // Wake the tablet automatically when a WhatsApp send or job application actually fails.
                // "yield" and LinkedIn's normal waiting states are not failures and must not interrupt the user.
                val screenAutomation = type0 in setOf("send_wa", "send_whatsapp", "li_apply", "nk_apply", "job_apply")
                if (screenAutomation && msg.startsWith("failed:", ignoreCase = true)) {
                    val label = if (type0.startsWith("li_") || type0.startsWith("nk_") || type0 == "job_apply") "Job application failed" else "WhatsApp automation failed"
                    com.tanush.stashr.hub.ui.AnnounceActivity.show(this@HubService, "$label: ${msg.removePrefix("failed:").trim().take(130)}", false, true)
                }
                ack(id, true, msg)
                if (type0 == "job_apply") askForNext()
            } catch (e: Exception) {
                val reason = (e.message ?: "Failed").take(130)
                if (type0 in setOf("send_wa", "send_whatsapp", "li_apply", "nk_apply", "job_apply")) {
                    val label = if (type0.startsWith("li_") || type0.startsWith("nk_") || type0 == "job_apply") "Job application failed" else "WhatsApp automation failed"
                    com.tanush.stashr.hub.ui.AnnounceActivity.show(this@HubService, "$label: $reason", false, true)
                }
                ack(id, false, e.message ?: "Failed")
                if (type0 == "job_apply") askForNext()
            }
        }
    }

    companion object {
        const val CHANNEL = "hub"
        private const val TAG = "StashrHub"
        const val NOTE_ID = 1
        const val ACTION_REPORT_NOW = "com.tanush.stashr.hub.REPORT_NOW"
        @Volatile var running: HubService? = null
        @Volatile var lastReport = 0L
        @Volatile var lastError = ""

        fun start(ctx: Context) { if (Prefs(ctx).paired) ContextCompat.startForegroundService(ctx, Intent(ctx, HubService::class.java)) }
        fun reportNow(ctx: Context) { if (!Prefs(ctx).tabletMode) ContextCompat.startForegroundService(ctx, Intent(ctx, HubService::class.java).setAction(ACTION_REPORT_NOW)) }
    }
}
