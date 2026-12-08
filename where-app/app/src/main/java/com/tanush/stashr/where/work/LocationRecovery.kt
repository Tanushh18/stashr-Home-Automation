package com.tanush.stashr.where.work

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.location.LocationManager
import android.os.Build
import android.provider.Settings
import com.tanush.stashr.where.R
import com.tanush.stashr.where.core.Prefs

/**
 * Android does not allow ordinary apps or remote servers to silently enable the device-wide
 * Location switch. When tracking is enabled but the switch is off, this recovery notice gives
 * the phone owner a direct, explicit route to Android's Location settings.
 */
object LocationRecovery {
    private const val CHANNEL = "location-recovery"
    private const val NOTIFICATION_ID = 4012

    fun isLocationEnabled(context: Context): Boolean = try {
        val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) manager.isLocationEnabled
        else manager.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
            manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
    } catch (_: Exception) {
        false
    }

    fun check(context: Context) {
        val app = context.applicationContext
        val prefs = Prefs(app)
        if (!prefs.linked || !prefs.alwaysOn) return
        val manager = app.getSystemService(NotificationManager::class.java) ?: return
        if (isLocationEnabled(app)) {
            manager.cancel(NOTIFICATION_ID)
            return
        }
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, "Location recovery", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Alerts when Stashr Location cannot update because device Location is off"
                setShowBadge(true)
            }
        )
        val settings = PendingIntent.getActivity(
            app, 4012,
            Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = Notification.Builder(app, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Stashr Location needs Location enabled")
            .setContentText("Location services are off. Turn them on to resume sharing updates with your Stashr.")
            .setStyle(Notification.BigTextStyle().bigText(
                "Stashr has not been able to get fresh location updates because the phone's Location switch is off. Android requires your approval to turn it on. Tap here to open Location settings; tracking will resume automatically once enabled."
            ))
            .setContentIntent(settings)
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_STATUS)
            .setPriority(Notification.PRIORITY_HIGH)
            .build()
        manager.notify(NOTIFICATION_ID, notification)
    }
}
