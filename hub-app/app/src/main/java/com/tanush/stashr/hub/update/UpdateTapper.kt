package com.tanush.stashr.hub.update

import android.view.accessibility.AccessibilityNodeInfo
import com.tanush.stashr.hub.whatsapp.WhatsAppAccessibility

/**
 * When Android asks "Update this app?" (the installer's own window), the app's Accessibility service presses its Update / Install
 * button, so nobody has to touch the tablet. Looks only at the system package installer's window, for at most 90 seconds.
 */
object UpdateTapper {
    private val INSTALLERS = setOf("com.google.android.packageinstaller", "com.android.packageinstaller", "com.samsung.android.packageinstaller")
    private val BUTTON = Regex("^\\s*(update|install|update anyway|install anyway|continue)\\s*$", RegexOption.IGNORE_CASE)
    @Volatile private var running = false

    fun start() {
        if (running) return
        running = true
        Thread {
            try {
                val end = System.currentTimeMillis() + 90_000
                while (System.currentTimeMillis() < end) {
                    val svc = WhatsAppAccessibility.instance
                    val hit = svc?.allRoots()?.firstOrNull { it.packageName?.toString() in INSTALLERS }?.let { find(it, 0) }
                    if (hit != null && svc.press(hit)) { Updater.lastMessage = "Pressed the installer's button"; Thread.sleep(2500); continue }
                    Thread.sleep(700)
                }
            } catch (_: Exception) {
            } finally { running = false }
        }.apply { isDaemon = true; name = "update-tapper" }.start()
    }

    private fun find(n: AccessibilityNodeInfo?, d: Int): AccessibilityNodeInfo? {
        if (n == null || d > 14) return null
        val t = (n.text ?: n.contentDescription)?.toString().orEmpty()
        if (BUTTON.matches(t) && n.isEnabled && (n.isClickable || n.className?.toString()?.contains("Button") == true)) return n
        for (i in 0 until n.childCount) find(n.getChild(i), d + 1)?.let { return it }
        return null
    }
}
