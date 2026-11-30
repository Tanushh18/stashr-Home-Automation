package com.tanush.stashr.where.work

import android.app.Notification
import android.content.ComponentName
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.tanush.stashr.where.core.Api
import com.tanush.stashr.where.core.NoticeLogic
import com.tanush.stashr.where.core.Prefs
import org.json.JSONArray
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * Shares this phone's notifications with Jarvis, so "What notifications do I have?" is answered with a short summary. Two switches,
 * both on this phone: "Share notifications with Jarvis" in Stashr Location, and Android's own Notification access for the app.
 * New notifications are sent in small batches (a few seconds after they arrive), dismissed ones are taken off; Stashr keeps them
 * a day. Only app name, title and a short text are sent (core/NoticeLogic.kt).
 */
class NoticeWatch : NotificationListenerService() {
    private val main = Handler(Looper.getMainLooper())
    private val items = LinkedHashMap<String, JSONObject>()
    private val removed = LinkedHashSet<String>()
    private var queued = false

    override fun onListenerConnected() {
        if (!Prefs(this).shareNotices) return
        // What is in the shade right now, once, so Jarvis knows about notifications from before the switch was turned on.
        try { activeNotifications?.forEach { add(it) } } catch (e: Exception) { /* not allowed right now */ }
        flushSoon()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null || !Prefs(this).shareNotices) return
        if (add(sbn)) flushSoon()
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        if (sbn == null || !Prefs(this).shareNotices) return
        synchronized(this) { items.remove(sbn.key); removed.add(sbn.key) }
        flushSoon()
    }

    private fun add(sbn: StatusBarNotification): Boolean {
        val n = sbn.notification ?: return false
        val ex = n.extras
        val title = ex?.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
        val text = (ex?.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: ex?.getCharSequence(Notification.EXTRA_TEXT))?.toString().orEmpty()
        val summary = (n.flags and Notification.FLAG_GROUP_SUMMARY) != 0
        val secret = n.visibility == Notification.VISIBILITY_SECRET
        if (!NoticeLogic.shareable(sbn.packageName, packageName, sbn.isOngoing, summary, n.category, secret, title, text)) return false
        val app = try { packageManager.getApplicationLabel(packageManager.getApplicationInfo(sbn.packageName, 0)).toString() } catch (e: Exception) { sbn.packageName }
        val o = JSONObject().put("key", sbn.key.take(200)).put("app", NoticeLogic.clean(app, 60)).put("title", NoticeLogic.clean(title, 140)).put("text", NoticeLogic.clean(text, 300)).put("at", sbn.postTime)
        synchronized(this) { items[sbn.key] = o; removed.remove(sbn.key); while (items.size > 50) items.remove(items.keys.first()) }
        return true
    }

    private fun flushSoon() {
        if (queued) return
        queued = true
        main.postDelayed({ queued = false; flush() }, 4000)
    }

    private fun flush() {
        val batch: List<JSONObject>
        val gone: List<String>
        synchronized(this) { batch = items.values.toList(); gone = removed.toList(); items.clear(); removed.clear() }
        if (batch.isEmpty() && gone.isEmpty()) return
        val app = applicationContext
        thread {
            try { Api(app).notices(JSONArray(batch), JSONArray(gone.take(100))) }
            catch (e: Exception) {
                // Offline: keep them for the next try (the newest 50).
                synchronized(this) { batch.forEach { items.putIfAbsent(it.optString("key"), it) }; removed.addAll(gone) }
            }
        }
    }

    companion object {
        /** Android's Notification access is switched on for this app. */
        fun allowed(ctx: Context): Boolean {
            val flat = Settings.Secure.getString(ctx.contentResolver, "enabled_notification_listeners").orEmpty()
            val me = ComponentName(ctx, NoticeWatch::class.java).flattenToString()
            return flat.split(":").any { it == me }
        }
        fun settingsIntent() = android.content.Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
    }
}
