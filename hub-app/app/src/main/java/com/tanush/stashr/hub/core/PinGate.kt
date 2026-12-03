package com.tanush.stashr.hub.core

import android.content.Context
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * The tablet's PIN, for people only. Jarvis is the home screen; once a PIN is set, a person who touches the tablet (or opens
 * another app, Settings, the app list) must enter it first. Automations are never stopped: the WhatsApp senders, the LinkedIn and
 * Naukri runners, Jarvis's voice and an app opened by voice all work while it is locked, because nothing they do is a touch on
 * the Jarvis screen and the guard steps aside while they hold the screen.
 *
 * After a correct PIN the tablet stays open while it is used and locks again after [LOCK_AFTER_MS] without a touch, or when
 * the screen goes off. Only a salted SHA-256 of the PIN is stored. Five wrong PINs in a row wait 30 seconds. The PIN can be
 * removed from the Stashr website (the tablet's "pin_clear" command) if it is forgotten.
 */
object PinGate {
    const val LOCK_AFTER_MS = 2 * 60_000L
    private const val WAIT_AFTER_WRONG_MS = 30_000L

    @Volatile private var unlockedUntil = 0L
    private val allowed = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private var wrong = 0
    private var waitUntil = 0L

    private fun prefs(ctx: Context) = ctx.applicationContext.getSharedPreferences("stashr-hub-pin", Context.MODE_PRIVATE)

    fun hasPin(ctx: Context): Boolean = prefs(ctx).getString("hash", null) != null

    /** True when a person must enter the PIN before using the tablet. */
    fun locked(ctx: Context, now: Long = System.currentTimeMillis()): Boolean = hasPin(ctx) && now >= unlockedUntil

    /** A touch while open keeps it open. */
    fun touch(ctx: Context, now: Long = System.currentTimeMillis()) { if (hasPin(ctx) && now < unlockedUntil) unlockedUntil = now + LOCK_AFTER_MS }

    fun lock() { unlockedUntil = 0L; allowed.clear() }

    /** Seconds left before another try is allowed (after five wrong PINs), else 0. */
    fun waitSeconds(now: Long = System.currentTimeMillis()): Int = if (now < waitUntil) ((waitUntil - now + 999) / 1000).toInt() else 0

    /** Checks the PIN; a right one opens the tablet. */
    fun check(ctx: Context, pin: String, now: Long = System.currentTimeMillis()): Boolean {
        if (waitSeconds(now) > 0) return false
        val p = prefs(ctx)
        val salt = p.getString("salt", null) ?: return true
        val ok = MessageDigest.isEqual(hash(salt, pin).toByteArray(), (p.getString("hash", "") ?: "").toByteArray())
        if (ok) { wrong = 0; unlockedUntil = now + LOCK_AFTER_MS } else if (++wrong >= 5) { wrong = 0; waitUntil = now + WAIT_AFTER_WRONG_MS }
        return ok
    }

    /** Sets a new PIN (4 to 8 digits) and leaves the tablet open. */
    fun set(ctx: Context, pin: String) {
        require(validPin(pin)) { "The PIN must be 4 to 8 digits" }
        val salt = ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
        prefs(ctx).edit().putString("salt", salt).putString("hash", hash(salt, pin)).putInt("len", pin.length).apply()
        unlockedUntil = System.currentTimeMillis() + LOCK_AFTER_MS
        com.tanush.stashr.hub.whatsapp.WhatsAppAccessibility.instance?.watchScope()
    }

    fun clear(ctx: Context) {
        prefs(ctx).edit().clear().apply()
        com.tanush.stashr.hub.whatsapp.WhatsAppAccessibility.instance?.watchScope()
    }

    /** How many digits the PIN has (the pad checks it as soon as that many are typed). */
    fun length(ctx: Context): Int = prefs(ctx).getInt("len", 4)

    /** Called by Stashr's own screens (Apps, the dashboard): locked -> back to Jarvis with the PIN pad. True when it sent it back. */
    fun bounce(act: android.app.Activity): Boolean {
        if (!locked(act)) return false
        act.startActivity(android.content.Intent(act, com.tanush.stashr.hub.ui.JarvisActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK or android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP or android.content.Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
            .putExtra(com.tanush.stashr.hub.ui.JarvisActivity.EXTRA_PIN, true))
        act.finish()
        return true
    }

    fun validPin(pin: String) = pin.length in 4..8 && pin.all { it.isDigit() }

    /** An app opened by voice ("open YouTube") may stay in front for a while without the PIN. */
    fun allow(pkg: String, forMs: Long = 20 * 60_000L) { allowed[pkg] = System.currentTimeMillis() + forMs }

    /**
     * The apps the server's automations drive (WhatsApp sending, LinkedIn and Naukri applying): never covered by the PIN, whatever
     * the flags say, so a job is never interrupted.
     */
    val AUTOMATION_APPS = setOf("com.whatsapp", "com.whatsapp.w4b", "com.linkedin.android", "naukriApp.appModules.login")

    @Volatile private var serverWorkUntil = 0L
    /** A command arrived from Stashr's server (a send, an apply, an app to open): the guard stays out of the way for a while. */
    fun serverCommand(forMs: Long = 3 * 60_000L) { serverWorkUntil = maxOf(serverWorkUntil, System.currentTimeMillis() + forMs) }

    /** Something automatic holds the screen right now: the guard must not interfere. */
    fun automationBusy(): Boolean = System.currentTimeMillis() < serverWorkUntil || TabletLock.linkedInActive || TabletLock.whatsappWants() ||
        com.tanush.stashr.hub.whatsapp.WaLeadSender.isBusy() || com.tanush.stashr.hub.whatsapp.WhatsAppSender.job?.let { !it.done && it.error == null } == true

    /** Packages that are part of Android itself or of typing, never sent back. */
    private val SYSTEM = setOf("android", "com.android.systemui", "com.samsung.android.honeyboard", "com.google.android.inputmethod.latin",
        "com.google.android.permissioncontroller", "com.android.permissioncontroller", "com.google.android.googlequicksearchbox", "com.google.android.tts",
        "com.samsung.android.app.aodservice", "com.android.packageinstaller", "com.google.android.packageinstaller")

    /**
     * True when the window that just came to the front must be covered by the PIN: a PIN is set, the tablet is locked, nothing
     * automatic is running, and it is another app that was not opened by voice. Pure apart from the clock and state above.
     */
    fun mustGuard(ctx: Context, pkg: String?, now: Long = System.currentTimeMillis()): Boolean {
        if (pkg.isNullOrEmpty() || pkg == ctx.packageName || pkg in SYSTEM || pkg in AUTOMATION_APPS) return false
        if (!locked(ctx, now) || automationBusy()) return false
        val until = allowed[pkg]
        return until == null || now >= until
    }

    private fun hash(salt: String, pin: String): String =
        MessageDigest.getInstance("SHA-256").digest((salt + ":" + pin).toByteArray()).joinToString("") { "%02x".format(it) }
}
