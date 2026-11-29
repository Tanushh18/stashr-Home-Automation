package com.tanush.stashr.where.work

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.content.ContextCompat
import com.tanush.stashr.where.R

/**
 * Jarvis in Stashr, for a phone the owner ticked: "papa ke phone se mummy ko call karo" (push type "call") and "open this link on
 * Mukta's phone" (push type "open_url"). Android does not let an app start a call or open a page from the background, so each one
 * is a high-priority notification; tapping it opens the dialer with the number filled in (ACTION_DIAL: the person still presses
 * Call, no CALL_PHONE permission) or the https link. Old pushes (more than 5 minutes) are ignored.
 */
object PhoneActions {
    private const val CHANNEL = "jarvis_actions"
    private const val FRESH_MS = 5 * 60_000L

    /** 10-13 digits; numbers of 12 or more digits carry the country code, so they are dialled with a "+". Pure. */
    fun dialNumber(raw: String?): String? {
        val d = (raw ?: "").filter { it.isDigit() }
        if (d.length < 10 || d.length > 13 || d.length != (raw ?: "").trim().length) return null
        return if (d.length >= 12) "+$d" else d
    }

    /** Only https links with a host. Pure. */
    fun safeUrl(raw: String?): Uri? {
        val s = (raw ?: "").trim()
        if (s.isEmpty() || s.length > 500 || s.any { it.isWhitespace() || it.code < 0x20 }) return null
        val u = try { Uri.parse(s) } catch (_: Exception) { return null }
        return if (u.scheme == "https" && !u.host.isNullOrEmpty() && u.userInfo == null) u else null
    }

    fun call(ctx: Context, number: String?, name: String?, sentTime: Long) {
        if (System.currentTimeMillis() - sentTime > FRESH_MS) return
        val dial = dialNumber(number) ?: return
        val who = name?.trim()?.take(60)?.ifEmpty { null } ?: dial
        val intent = Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + Uri.encode(dial))).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        show(ctx, "call:$dial", "Jarvis: call $who", "Tap to open the dialer with $dial. Press Call there to ring.", intent)
    }

    fun openUrl(ctx: Context, url: String?, sentTime: Long) {
        if (System.currentTimeMillis() - sentTime > FRESH_MS) return
        val uri = safeUrl(url) ?: return
        val intent = Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        show(ctx, "url:$uri", "Jarvis: open ${uri.host}", "Tap to open $uri", intent)
    }

    private fun show(ctx: Context, key: String, title: String, text: String, intent: Intent) {
        val app = ctx.applicationContext
        val nm = app.getSystemService(NotificationManager::class.java) ?: return
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(app, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Jarvis calls and links", NotificationManager.IMPORTANCE_HIGH))
        val id = key.hashCode()
        val tap = PendingIntent.getActivity(app, id, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = Notification.Builder(app, CHANNEL).setSmallIcon(R.drawable.ic_stat).setContentTitle(title).setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text)).setCategory(if (key.startsWith("call:")) Notification.CATEGORY_CALL else Notification.CATEGORY_RECOMMENDATION)
            .setContentIntent(tap).setAutoCancel(true).build()
        nm.notify(id, n)
    }
}
