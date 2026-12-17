package com.tanush.stashr.hub.core

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.graphics.PixelFormat
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowManager

/**
 * Keeps the screen on while a job form is open. A form can wait minutes for the models, and Accessibility taps do not count as
 * someone using the tablet: the screen then timed out (or the clock screensaver came), the form was gone and the job failed
 * (17 Dec 2026). A one-pixel overlay with FLAG_KEEP_SCREEN_ON holds the screen without touching what is shown.
 */
object ScreenKeeper {
    private var view: View? = null
    private val main = Handler(Looper.getMainLooper())

    fun on(svc: AccessibilityService?) {
        if (svc == null) return
        main.post {
            if (view != null) return@post
            try {
                val wm = svc.getSystemService(Context.WINDOW_SERVICE) as WindowManager
                val v = View(svc)
                val lp = WindowManager.LayoutParams(1, 1, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE,
                    PixelFormat.TRANSLUCENT).apply { gravity = Gravity.TOP or Gravity.START }
                wm.addView(v, lp)
                view = v
            } catch (_: Exception) { }
        }
    }

    fun off(svc: AccessibilityService?) {
        main.post {
            val v = view ?: return@post
            view = null
            try { (svc?.getSystemService(Context.WINDOW_SERVICE) as? WindowManager)?.removeView(v) } catch (_: Exception) { }
        }
    }
}
