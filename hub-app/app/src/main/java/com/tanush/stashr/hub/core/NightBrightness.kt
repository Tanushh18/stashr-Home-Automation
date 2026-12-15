package com.tanush.stashr.hub.core

import android.content.Context
import android.provider.Settings
import java.util.Calendar
import java.util.TimeZone

/**
 * From 23:00 to 06:30 (India time) the tablet's screen brightness stays at 0 whatever the tablet is doing (searching, applying, WhatsApp),
 * and the earlier brightness comes back in the morning. Needs the one-time grant
 *   adb shell appops set com.tanush.stashr.hub WRITE_SETTINGS allow
 * Without it nothing changes.
 */
object NightBrightness {
    private const val FROM = 23 * 60
    private const val TO = 6 * 60 + 30

    fun isNight(now: Calendar = Calendar.getInstance(TimeZone.getTimeZone("Asia/Kolkata"))): Boolean {
        val m = now.get(Calendar.HOUR_OF_DAY) * 60 + now.get(Calendar.MINUTE)
        return m >= FROM || m < TO
    }

    private var watching = false

    /** Whatever changes the brightness at night (another app, the system, the Hub's own screens) is set back to 0 at once. */
    fun watch(ctx: Context) {
        if (watching) return
        watching = true
        val app = ctx.applicationContext
        val obs = object : android.database.ContentObserver(android.os.Handler(android.os.Looper.getMainLooper())) {
            override fun onChange(selfChange: Boolean) { enforce(app) }
        }
        app.contentResolver.registerContentObserver(Settings.System.getUriFor(Settings.System.SCREEN_BRIGHTNESS), false, obs)
        app.contentResolver.registerContentObserver(Settings.System.getUriFor(Settings.System.SCREEN_BRIGHTNESS_MODE), false, obs)
    }

    /** What a window of the Hub asks for: 0 at night, else [normal]. */
    fun windowLevel(normal: Float): Float = if (isNight()) 0f else normal

    /** Called every few seconds and on every change. Never throws. */
    fun enforce(ctx: Context) {
        try {
            if (!Settings.System.canWrite(ctx)) return
            val cr = ctx.contentResolver
            val p = ctx.getSharedPreferences("night_brightness", Context.MODE_PRIVATE)
            val level = Settings.System.getInt(cr, Settings.System.SCREEN_BRIGHTNESS, 0)
            val mode = Settings.System.getInt(cr, Settings.System.SCREEN_BRIGHTNESS_MODE, Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL)
            if (isNight()) {
                if (!p.getBoolean("dimmed", false)) p.edit().putBoolean("dimmed", true).putInt("level", level).putInt("mode", mode).apply()
                if (mode != Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL) Settings.System.putInt(cr, Settings.System.SCREEN_BRIGHTNESS_MODE, Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL)
                if (level != 0) Settings.System.putInt(cr, Settings.System.SCREEN_BRIGHTNESS, 0)
            } else if (p.getBoolean("dimmed", false)) {
                Settings.System.putInt(cr, Settings.System.SCREEN_BRIGHTNESS, p.getInt("level", 100).coerceAtLeast(1))
                Settings.System.putInt(cr, Settings.System.SCREEN_BRIGHTNESS_MODE, p.getInt("mode", Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL))
                p.edit().putBoolean("dimmed", false).apply()
            }
        } catch (_: Throwable) { }
    }
}
