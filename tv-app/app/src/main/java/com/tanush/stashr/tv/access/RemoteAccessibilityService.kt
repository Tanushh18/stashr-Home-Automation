package com.tanush.stashr.tv.access

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.content.Intent
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent

/**
 * Lets Stashr press Home / Back on the TV and learn which app is open. It reads no screen content
 * (canRetrieveWindowContent is off): only the package name of the window that just came forward.
 */
class RemoteAccessibilityService : AccessibilityService() {
    override fun onServiceConnected() { instance = this }
    override fun onUnbind(intent: android.content.Intent?): Boolean { stopVolume(); if (instance === this) instance = null; return super.onUnbind(intent) }
    override fun onInterrupt() {}

    /**
     * The remote's Google Play button (KEYCODE_BUTTON_2): the TV's own system code would open the Play Store before any app sees it.
     * The key filter sees it first, so Stashr takes it and opens the pendrive folder instead.
     * Volume: while a service filters keys, Android gives a held button no repeats, so one hold moved the volume by one step only.
     * Stashr moves the volume itself and keeps moving it until the button is let go. Every other key passes through untouched.
     */
    override fun onKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_VOLUME_UP || event.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) return onVolume(event)
        if (event.keyCode != KeyEvent.KEYCODE_BUTTON_2) return false
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            try { startActivity(Intent(this, com.tanush.stashr.tv.ui.UsbBrowserActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) { return false }
        }
        return true
    }

    private val handler = Handler(Looper.getMainLooper())
    private var held = 0
    private var steps = 0
    private val repeat = object : Runnable {
        override fun run() {
            // The step limit ends it if the button's release never arrives.
            if (held == 0 || steps >= MAX_STEPS) return
            steps++
            moveVolume(held)
            handler.postDelayed(this, REPEAT_MS)
        }
    }

    private fun onVolume(event: KeyEvent): Boolean {
        val audio = getSystemService(AUDIO_SERVICE) as AudioManager
        if (audio.isVolumeFixed) return false
        if (event.action == KeyEvent.ACTION_UP) stopVolume()
        else if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            stopVolume()
            held = event.keyCode
            moveVolume(held)
            handler.postDelayed(repeat, HOLD_MS)
        }
        return true
    }

    private fun moveVolume(key: Int) = (getSystemService(AUDIO_SERVICE) as AudioManager)
        .adjustVolume(if (key == KeyEvent.KEYCODE_VOLUME_UP) AudioManager.ADJUST_RAISE else AudioManager.ADJUST_LOWER, AudioManager.FLAG_SHOW_UI)

    private fun stopVolume() { held = 0; steps = 0; handler.removeCallbacks(repeat) }

    /** While our own update waits for its "Update" tap, press it in Android's installer so the update installs without anyone touching the remote. */
    private fun confirmOwnUpdate(pkg: String) {
        if (System.currentTimeMillis() > com.tanush.stashr.tv.update.Updater.confirmUntil || !pkg.contains("packageinstaller")) return
        val root = rootInActiveWindow ?: return
        for (word in listOf("Update", "Install", "UPDATE", "INSTALL")) {
            val hit = root.findAccessibilityNodeInfosByText(word).firstOrNull { it.isClickable || it.parent?.isClickable == true } ?: continue
            (if (hit.isClickable) hit else hit.parent).performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK)
            return
        }
    }

    override fun onAccessibilityEvent(e: AccessibilityEvent?) {
        e?.packageName?.toString()?.let { confirmOwnUpdate(it) }
        if (e?.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
        val pkg = e.packageName?.toString() ?: return
        if (pkg == "android" || pkg == "com.android.systemui" || pkg.contains("inputmethod") || pkg.contains("keyboard")) return
        val label = try { val pm = packageManager; pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString() } catch (x: Exception) { pkg }
        foreground = pkg to label
    }

    companion object {
        private const val HOLD_MS = 400L
        private const val REPEAT_MS = 120L
        private const val MAX_STEPS = 60
        @Volatile var instance: RemoteAccessibilityService? = null
        /** (package, label) of the app that came forward last, or null. */
        @Volatile var foreground: Pair<String, String>? = null

        fun enabled(ctx: Context): Boolean {
            val want = ctx.packageName + "/" + RemoteAccessibilityService::class.java.name
            val list = Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: return false
            return list.split(':').any { it.equals(want, true) || it.equals(ctx.packageName + "/" + RemoteAccessibilityService::class.java.name.removePrefix(ctx.packageName), true) }
        }

        fun home(): Boolean = instance?.performGlobalAction(GLOBAL_ACTION_HOME) ?: false
        fun back(): Boolean = instance?.performGlobalAction(GLOBAL_ACTION_BACK) ?: false
    }
}
