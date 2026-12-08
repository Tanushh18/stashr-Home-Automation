package com.tanush.stashr.hub.core

import android.content.Context

/** What the app remembers: the server, its device token, and whether this is the home tablet or a family phone. */
class Prefs(ctx: Context) {
    private val p = ctx.applicationContext.getSharedPreferences("stashr-hub", Context.MODE_PRIVATE)

    var server: String
        get() = p.getString("server", null) ?: com.tanush.stashr.hub.BuildConfig.DEFAULT_SERVER
        set(v) = p.edit().putString("server", v.trim().trimEnd('/')).apply()

    /** The backup server. Both servers share one database, so the same device token works on either. */
    var server2: String
        get() = p.getString("server2", null) ?: com.tanush.stashr.hub.BuildConfig.DEFAULT_SERVER2
        set(v) = p.edit().putString("server2", v.trim().trimEnd('/')).apply()

    /** The server that answered last: tried first next time. */
    private var good: String
        get() = p.getString("serverGood", "") ?: ""
        set(v) = p.edit().putString("serverGood", v).apply()

    /** Both servers, the one that worked last first. */
    val servers: List<String>
        get() {
            // A local test build only ever talks to its one local server, whatever an older install saved.
            if (com.tanush.stashr.hub.BuildConfig.LOCAL_ONLY) return listOf(com.tanush.stashr.hub.BuildConfig.DEFAULT_SERVER)
            // The built-in addresses always come after the saved ones: an address saved by an older version of the app (say, only the old
            // server) must never hide the current servers. The one that answered last is tried first.
            val all = (listOf(server, server2) + com.tanush.stashr.hub.BuildConfig.DEFAULT_SERVERS.split(",")).map { it.trim() }.filter { it.startsWith("https://") }.distinct()
            return if (good in all) listOf(good) + all.filter { it != good } else all
        }

    fun serverWorked(url: String) { if (good != url) good = url }
    var token: String
        get() = p.getString("token", "") ?: ""
        set(v) = p.edit().putString("token", v).apply()
    /** "hub" (the home tablet) or "phone" (a family phone). Empty until paired. */
    var role: String
        get() = p.getString("role", "") ?: ""
        set(v) = p.edit().putString("role", v).apply()
    var deviceName: String
        get() = p.getString("deviceName", "") ?: ""
        set(v) = p.edit().putString("deviceName", v).apply()
    var cameraArmed: Boolean
        get() = p.getBoolean("cameraArmed", false)
        set(v) = p.edit().putBoolean("cameraArmed", v).apply()
    /** After a WhatsApp message or an announcement woke the screen, put it back to sleep. */
    var screenOffAfter: Boolean
        get() = p.getBoolean("screenOffAfter", true)
        set(v) = p.edit().putBoolean("screenOffAfter", v).apply()
    /** The Jarvis master switch from the Stashr website (sent with every report answer). Off: no "Hey Jarvis" listening, no talk button. */
    var jarvisOn: Boolean
        get() = p.getBoolean("jarvisOn", true)
        set(v) = p.edit().putBoolean("jarvisOn", v).apply()
    /** Legacy preference retained for upgrades. The Stashr Command Centre is always the tablet's Home screen. */
    var jarvisHome: Boolean
        get() = p.getBoolean("jarvisHome", false)
        set(v) = p.edit().putBoolean("jarvisHome", v).apply()
    /** The small floating Jarvis over other apps (ui/JarvisBubble.kt). */
    var bubbleOn: Boolean
        get() = p.getBoolean("bubbleOn", true)
        set(v) = p.edit().putBoolean("bubbleOn", v).apply()
    /**
     * "Hey Jarvis" on the tablet (Jarvis 2.0): only the on-device detector listens (voice/WakeWord.kt), never Android's speech
     * recogniser in a loop, and no sound leaves the tablet until it has heard the wake word. On by default; the dashboard switches it.
     * A new key: the safety switch of 1.21 saved "voiceOn" as false on every tablet.
     */
    var wakeOn: Boolean
        get() = p.getBoolean("wakeOn2", true)
        set(v) = p.edit().putBoolean("wakeOn2", v).apply()
    /** How sure the detector must be: "strict" (default), "balanced" or "relaxed" (voice/WakeGate.kt). */
    var wakeLevel: String
        get() = p.getString("wakeLevel", "strict") ?: "strict"
        set(v) = p.edit().putString("wakeLevel", v).apply()
    /** "Hey Jarvis" listens only while the screen is on (off by default: it keeps listening with the screen off). */
    var wakeScreenOnly: Boolean
        get() = p.getBoolean("wakeScreenOnly2", false)
        set(v) = p.edit().putBoolean("wakeScreenOnly2", v).apply()
    /** Power saving (always on by default, plugged in or not): scans the Wi-Fi and tests the speed less, and lets the screen sleep dimmed. */
    var batterySaver: Boolean
        get() = p.getBoolean("batterySaver", true)
        set(v) = p.edit().putBoolean("batterySaver", v).apply()
    /** Fullscreen: the status bar and the navigation buttons are hidden while Stashr Hub is open. Swipe from the edge to see them for a moment. */
    var hideStatusBar: Boolean
        get() = p.getBoolean("hideStatusBar", true)
        set(v) = p.edit().putBoolean("hideStatusBar", v).apply()
    /** Apps pinned on the Stashr home screen (package names). null = never changed: the defaults in LauncherActivity apply. */
    var homeApps: Set<String>?
        get() = p.getString("homeApps", null)?.split('\u0001')?.filter { it.isNotEmpty() }?.toSet()
        set(v) = p.edit().apply { if (v == null) remove("homeApps") else putString("homeApps", v.joinToString("\u0001")) }.apply()
    var cameraSensitivity: Int
        get() = p.getInt("cameraSensitivity", 5)
        set(v) = p.edit().putInt("cameraSensitivity", v).apply()
    var cameraVideo: Boolean
        get() = p.getBoolean("cameraVideo", true)
        set(v) = p.edit().putBoolean("cameraVideo", v).apply()

    /** The key for local mode on the home Wi-Fi, handed out by the server with every report answer. */
    var localKey: String
        get() = p.getString("localKey", "") ?: ""
        set(v) = p.edit().putString("localKey", v).apply()

    /** Tablet mode (core/TabletMode.kt): a plain tablet, nothing of Stashr runs and the server keeps its work waiting. */
    var tabletMode: Boolean
        get() = p.getBoolean("tabletMode", false)
        set(v) = p.edit().putBoolean("tabletMode", v).commit().let { }
    /** Tablet mode just ended: the hub service tells the server before its first report. */
    var standbyResumePending: Boolean
        get() = p.getBoolean("standbyResumePending", false)
        set(v) = p.edit().putBoolean("standbyResumePending", v).apply()

    val paired get() = token.startsWith("sh_") && role.isNotEmpty()

    fun forget() = p.edit().remove("localKey").remove("token").remove("role").remove("deviceName").apply()
}
