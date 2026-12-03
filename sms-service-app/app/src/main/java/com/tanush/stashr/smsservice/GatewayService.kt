package com.tanush.stashr.smsservice

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.telephony.SmsManager
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicInteger

// The service is awake only while there is something to do. Every message arrives through the Stashr server (the websites hand
// their SMS to it, and it passes on the We Three lead campaign): the service holds one request open on Stashr ("long poll",
// ~25 seconds, answered the moment a message arrives), so it does not need to ask every few seconds. When nothing has been
// waiting for IdlePolicy.IDLE_STOP_MS the service stops itself and leaves a one-minute alarm (IdleWake) that wakes it up again when
// a message or a sending window comes. A message can be a normal SMS, or "display" mode (the admin chose app-preview): then this
// phone only shows the OTP.
class GatewayService : Service() {

    @Volatile private var running = false
    @Volatile private var stoppingForIdle = false
    @Volatile private var lastWorkAt = 0L
    /** The soonest sending window the servers reported (seconds), used to time the next wake-up. */
    @Volatile private var wakeHintSec: Long? = null
    private val busy = AtomicInteger(0)
    private val workers = ArrayList<Thread>()
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startInForeground()
        stoppingForIdle = false
        // A fresh start counts as work: the service gets time to ask the servers what is waiting before it may sleep again.
        markWork()
        // Awake now: the sleeping phone's alarm is not needed until the service goes back to sleep.
        IdleWake.cancel(this)
        Config.prefs(this).edit().putBoolean(Config.KEY_ACTIVE, true).apply()
        // If the system or an OEM task-killer stops us while we are working, this alarm brings us back.
        Watchdog.schedule(this, 5 * 60 * 1000L)
        if (!running) {
            running = true
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "smsservice:gateway").apply { acquire() }
            // Keeper: reads the server addresses from the Stashr registry (every 10 minutes, and when every address fails)
            // and puts the service to sleep when it has been idle long enough.
            workers.add(Thread {
                while (running) {
                    try { Registry.refreshIfOld(this) } catch (_: Exception) { }
                    if (IdlePolicy.shouldStop(System.currentTimeMillis(), lastWorkAt, busy.get() > 0)) {
                        sleepNow()
                        return@Thread
                    }
                    try { Thread.sleep(5_000L) } catch (_: InterruptedException) { return@Thread }
                }
            }.also { it.start() })
            for (svc in Config.SERVICES) {
                workers.add(Thread { pollLoop(svc) }.also { it.start() })
            }
        }
        return START_STICKY
    }

    private fun markWork() {
        lastWorkAt = System.currentTimeMillis()
    }

    /** Nothing left to do: stop, and leave the alarm that checks again (not when the user pressed Stop). */
    private fun sleepNow() {
        if (!Config.prefs(this).getBoolean(Config.KEY_ENABLED, false)) return
        stoppingForIdle = true
        Watchdog.cancel(this)
        IdleWake.schedule(this, IdlePolicy.nextCheckMs(wakeHintSec))
        stopSelf()
    }

    // Swiped away from recents: make sure we come straight back (unless we are going to sleep anyway).
    override fun onTaskRemoved(rootIntent: Intent?) {
        if (!stoppingForIdle && Config.prefs(this).getBoolean(Config.KEY_ENABLED, false)) Watchdog.schedule(this, 2000L)
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        val prefs = Config.prefs(this)
        when {
            stoppingForIdle -> { }   // sleeping on purpose: the wake alarm is already set
            prefs.getBoolean(Config.KEY_ENABLED, false) -> Watchdog.schedule(this, 5000L)   // killed while it should be running
            else -> {                // user pressed Stop
                Watchdog.cancel(this)
                IdleWake.cancel(this)
            }
        }
        prefs.edit().putBoolean(Config.KEY_ACTIVE, false).apply()
        running = false
        workers.forEach { it.interrupt() }
        workers.clear()
        wakeLock?.let { if (it.isHeld) it.release() }
        super.onDestroy()
    }

    private fun startInForeground() {
        val channelId = "gateway"
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(
            NotificationChannel(channelId, "SMS Service", NotificationManager.IMPORTANCE_LOW)
        )
        val notification = Notification.Builder(this, channelId)
            .setContentTitle("SMS Service running")
            .setContentText("Sending messages. It goes back to sleep by itself when the queue is empty.")
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setOngoing(true)
            .setContentIntent(
                PendingIntent.getActivity(
                    this, 0, Intent(this, MainActivity::class.java),
                    PendingIntent.FLAG_IMMUTABLE
                )
            )
            .build()
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(1, notification)
        }
    }

    private fun call(svc: Svc, method: String, path: String, body: String?, deviceId: String, deviceName: String): GatewayHttp.Resp =
        GatewayHttp.call(this, svc, method, path, body, deviceId, deviceName)

    private fun pollLoop(svc: Svc) {
        val prefs = Config.prefs(this)
        val deviceId = Config.deviceId(this)
        val deviceName = Config.deviceName()
        var failures = 0
        var lastStatusAt = 0L

        while (running) {
            try {
                // Held open on Stashr for up to LONG_POLL_SEC and answered the moment a message arrives.
                val startedAt = System.currentTimeMillis()
                val next = call(svc, "GET", "/next?wait=${IdlePolicy.LONG_POLL_SEC}", null, deviceId, deviceName)
                failures = 0
                if (next.code == 200 || next.code == 204) {
                    prefs.edit()
                        .putLong(Config.beatKey(svc), System.currentTimeMillis())
                        .putInt(Config.queueKey(svc), next.pending)
                        .apply()
                }
                if (next.code == 200) {
                    busy.incrementAndGet()
                    try {
                        handleJob(svc, JSONObject(next.body), deviceId, deviceName)
                    } finally {
                        busy.decrementAndGet()
                        markWork()
                    }
                }
                if (next.code == 401) note(svc, "Wrong SMS key: set it on this screen")
                // A server that answered at once did not hold the request open (an error, or a server without the SMS service): do not spin.
                val pause = if (next.code != 200 && System.currentTimeMillis() - startedAt < 2000L) 3000L else 0L

                if (System.currentTimeMillis() - lastStatusAt > 20_000L) {
                    lastStatusAt = System.currentTimeMillis()
                    try {
                        val st = call(svc, "GET", "/status", null, deviceId, deviceName)
                        if (st.code == 200) {
                            prefs.edit().putString(Config.statusKey(svc), st.body).apply()
                            readWork(st.body)
                        }
                    } catch (_: Exception) { }
                }
                if (pause > 0) Thread.sleep(pause)
            } catch (_: InterruptedException) {
                return
            } catch (e: Exception) {
                failures++
                note(svc, "Server unreachable (${e.javaClass.simpleName})")
                try { Thread.sleep(minOf(30000L, 3000L * failures)) } catch (_: InterruptedException) { return }
            }
        }
    }

    /** Stashr's /status says whether something is waiting for this phone: that keeps the service awake. */
    private fun readWork(body: String) {
        try {
            val o = JSONObject(body)
            // A server without the SMS service has no "work" field: stay awake like before.
            if (!o.has("work")) { markWork(); return }
            if (o.optBoolean("work", false)) markWork()
            val w = o.optLong("wakeInSec", 0L)
            wakeHintSec = if (!o.isNull("wakeInSec") && w > 0) w else null
        } catch (_: Exception) { }
    }

    /** One message from a server: shown as an OTP when it is "display" mode, otherwise sent as an SMS from this SIM. */
    private fun handleJob(svc: Svc, job: JSONObject, deviceId: String, deviceName: String) {
        val prefs = Config.prefs(this)
        val id = job.getString("id")
        val to = job.getString("phoneNumber")
        if (job.optString("mode", "sms") == "display") {
            val text = job.optString("message")
            val otp = Regex("[A-Z0-9]{4,8}").find(text)?.value ?: text
            showOtpNotification(to, otp)
            call(svc, "POST", "/$id/result", """{"status":"sent"}""", deviceId, deviceName)
            prefs.edit().putInt(Config.sentKey(svc), prefs.getInt(Config.sentKey(svc), 0) + 1).apply()
            note(svc, "OTP available for …${to.takeLast(4)}")
            Config.appendLog(this, svc.id, to, true, "OTP: $otp", id)
            return
        }
        try {
            sendSms(to, job.getString("message"), id, svc.id)
            call(svc, "POST", "/$id/result", """{"status":"sent"}""", deviceId, deviceName)
            prefs.edit().putInt(Config.sentKey(svc), prefs.getInt(Config.sentKey(svc), 0) + 1).apply()
            note(svc, "Sent to …${to.takeLast(4)}")
            Config.appendLog(this, svc.id, to, true, "Sent, waiting for delivery report", id)
        } catch (e: Exception) {
            val err = JSONObject().put("status", "failed").put("error", e.message ?: "send error")
            call(svc, "POST", "/$id/result", err.toString(), deviceId, deviceName)
            note(svc, "Send failed: ${e.message}")
            Config.appendLog(this, svc.id, to, false, e.message ?: "send error", id)
        }
    }

    private fun showOtpNotification(phone: String, otp: String) {
        val channelId = "otp-viewer"
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(
                NotificationChannel(channelId, "Login OTPs", NotificationManager.IMPORTANCE_HIGH)
            )
        }
        val notification = Notification.Builder(this, channelId)
            .setContentTitle("Stashr login OTP")
            .setContentText("$otp · phone ending ${phone.takeLast(4)}")
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setStyle(Notification.BigTextStyle().bigText("OTP: $otp\nFor phone ending ${phone.takeLast(4)}"))
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(
                this, 0, Intent(this, MainActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            ))
            .build()
        nm.notify((phone + otp).hashCode() and 0x7fffffff, notification)
    }

    private val requestCodes = AtomicInteger(1000)

    @Suppress("DEPRECATION")
    private fun sendSms(to: String, text: String, queueId: String, svcId: String) {
        val sms = if (Build.VERSION.SDK_INT >= 31) getSystemService(SmsManager::class.java) else SmsManager.getDefault()
        val parts = sms.divideMessage(text)
        val sentIntents = ArrayList<PendingIntent>()
        val deliveryIntents = ArrayList<PendingIntent>()
        for (i in parts.indices) {
            // Android needs a unique requestCode per PendingIntent (extras don't count).
            sentIntents.add(statusIntent(SmsStatusReceiver.ACTION_SENT, queueId, to, svcId))
            deliveryIntents.add(statusIntent(SmsStatusReceiver.ACTION_DELIVERED, queueId, to, svcId))
        }
        sms.sendMultipartTextMessage(to, null, parts, sentIntents, deliveryIntents)
    }

    private fun statusIntent(action: String, queueId: String, to: String, svcId: String): PendingIntent =
        PendingIntent.getBroadcast(
            this,
            requestCodes.incrementAndGet(),
            Intent(this, SmsStatusReceiver::class.java).setAction(action)
                .putExtra("qid", queueId).putExtra("to", to).putExtra("svc", svcId),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        )

    private fun note(svc: Svc, s: String) {
        Config.prefs(this).edit().putString(Config.lastKey(svc), s).apply()
    }
}
