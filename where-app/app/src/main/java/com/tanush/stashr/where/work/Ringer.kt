package com.tanush.stashr.where.work

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import com.tanush.stashr.where.R

/**
 * "Ring Papa's phone" from Jarvis in Stashr: plays the alarm sound loudly for 30 seconds, even when the phone is on silent (alarm
 * volume, raised to its maximum for the ring and put back after), with a notification whose "Found it" button stops it.
 * Only the server's push for a linked phone starts it (FcmService checks that the phone is linked).
 */
object Ringer {
    private const val CHANNEL = "find_phone"
    private const val NOTE_ID = 4242
    private const val RING_MS = 30_000L
    private var player: MediaPlayer? = null
    private var oldVolume = -1
    private var appCtx: Context? = null
    private val main = Handler(Looper.getMainLooper())
    private val stopper = Runnable { stopNow(null) }

    fun ring(ctx: Context) { main.post { start(ctx) } }

    private fun start(ctx: Context) {
        val app = ctx.applicationContext
        stopNow(app)
        appCtx = app
        val am = app.getSystemService(AudioManager::class.java)
        // Do Not Disturb can refuse a volume change: then it rings at the alarm volume the phone already has.
        if (am != null) try {
            oldVolume = am.getStreamVolume(AudioManager.STREAM_ALARM)
            am.setStreamVolume(AudioManager.STREAM_ALARM, am.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0)
        } catch (_: Exception) { oldVolume = -1 }
        val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
        player = try {
            MediaPlayer().apply {
                setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                setDataSource(app, uri)
                isLooping = true
                prepare()
                start()
            }
        } catch (e: Exception) { null }
        show(app)
        main.postDelayed(stopper, RING_MS)
    }

    fun stopNow(ctx: Context?) {
        main.removeCallbacks(stopper)
        player?.let { try { it.stop() } catch (_: Exception) {}; it.release() }
        player = null
        val app = ctx?.applicationContext ?: appCtx
        if (oldVolume >= 0 && app != null) try { app.getSystemService(AudioManager::class.java)?.setStreamVolume(AudioManager.STREAM_ALARM, oldVolume, 0) } catch (_: Exception) {}
        oldVolume = -1
        app?.getSystemService(NotificationManager::class.java)?.cancel(NOTE_ID)
    }

    private fun show(app: Context) {
        val nm = app.getSystemService(NotificationManager::class.java) ?: return
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(app, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Find this phone", NotificationManager.IMPORTANCE_HIGH))
        val stop = PendingIntent.getBroadcast(app, 0, Intent(app, StopReceiver::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = Notification.Builder(app, CHANNEL).setSmallIcon(R.drawable.ic_stat).setContentTitle("Stashr is ringing this phone")
            .setContentText("Someone at home is looking for it. Tap “Found it” to stop.")
            .setDeleteIntent(stop).setContentIntent(stop)
            .addAction(Notification.Action.Builder(null, "Found it", stop).build())
            .setOngoing(true).build()
        nm.notify(NOTE_ID, n)
    }

    /** "Found it" (or swiping the notification away). */
    class StopReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = stopNow(context)
    }
}
