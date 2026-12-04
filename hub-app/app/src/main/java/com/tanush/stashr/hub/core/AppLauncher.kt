package com.tanush.stashr.hub.core

import android.content.Context
import android.content.Intent
import java.util.Locale

/**
 * "Open YouTube" on the tablet: finds the installed app for a spoken name and opens it. Spoken names and the app's own label are
 * compared after cleaning ("you tube" = "YouTube", "insta" = "Instagram"); a few common names point straight at their package.
 * The app opened is allowed past the PIN guard for a while (it was asked for by voice, see [PinGate]).
 */
object AppLauncher {
    /** Spoken name -> package, for names a label match gets wrong (Camera, Gallery, Play Store...). */
    private val KNOWN = mapOf(
        "youtube" to "com.google.android.youtube", "yt" to "com.google.android.youtube",
        "youtube music" to "com.google.android.apps.youtube.music", "yt music" to "com.google.android.apps.youtube.music",
        "whatsapp" to "com.whatsapp", "whatsapp business" to "com.whatsapp.w4b",
        "chrome" to "com.android.chrome", "google chrome" to "com.android.chrome", "browser" to "com.sec.android.app.sbrowser",
        "camera" to "com.sec.android.app.camera", "gallery" to "com.sec.android.gallery3d", "photos" to "com.google.android.apps.photos",
        "play store" to "com.android.vending", "playstore" to "com.android.vending", "store" to "com.android.vending",
        "maps" to "com.google.android.apps.maps", "google maps" to "com.google.android.apps.maps",
        "gmail" to "com.google.android.gm", "mail" to "com.google.android.gm", "calendar" to "com.google.android.calendar",
        "clock" to "com.sec.android.app.clockpackage", "alarm" to "com.sec.android.app.clockpackage", "calculator" to "com.sec.android.app.popupcalculator",
        "spotify" to "com.spotify.music", "netflix" to "com.netflix.mediaclient", "prime video" to "com.amazon.avod.thirdpartyclient",
        "hotstar" to "in.startv.hotstar", "jiohotstar" to "in.startv.hotstar", "instagram" to "com.instagram.android", "insta" to "com.instagram.android",
        "linkedin" to "com.linkedin.android", "telegram" to "org.telegram.messenger", "files" to "com.sec.android.app.myfiles", "my files" to "com.sec.android.app.myfiles",
        "android settings" to "com.android.settings", "tablet settings" to "com.android.settings", "phone settings" to "com.android.settings"
    )

    data class Candidate(val pkg: String, val label: String)

    /** Lower case, letters and digits only, no spaces: "You Tube!" -> "youtube". Pure. */
    fun key(s: String): String = s.lowercase(Locale.ROOT).replace(Regex("""[^\p{L}\p{N}]+"""), "")

    /**
     * The best installed app for a spoken name, or null. Exact package for known names, then exact label, then a label that
     * starts with the name, then one that contains it (the shortest wins: "YouTube" before "YouTube Music"). Pure.
     */
    fun pick(spoken: String, apps: List<Candidate>): Candidate? {
        val said = spoken.lowercase(Locale.ROOT).replace(Regex("""\b(app|application|the|my|please)\b"""), " ").replace(Regex("""\s+"""), " ").trim()
        if (said.isEmpty()) return null
        KNOWN[said]?.let { p -> apps.firstOrNull { it.pkg == p }?.let { return it } }
        val k = key(said)
        if (k.length < 2) return null
        apps.firstOrNull { key(it.label) == k }?.let { return it }
        apps.filter { key(it.label).startsWith(k) }.minByOrNull { it.label.length }?.let { return it }
        apps.filter { key(it.label).contains(k) }.minByOrNull { it.label.length }?.let { return it }
        // "whatsapp" said, label "WhatsApp Business" only: the package name helps too.
        return apps.filter { key(it.pkg).contains(k) }.minByOrNull { it.pkg.length }
    }

    private fun installed(ctx: Context): List<Candidate> {
        val pm = ctx.packageManager
        return pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
            .filter { it.activityInfo.packageName != ctx.packageName }
            .map { Candidate(it.activityInfo.packageName, it.loadLabel(pm).toString()) }
            .distinctBy { it.pkg }
    }

    /** True when an installed app's name is exactly what was said ("open YouTube" inside WhatsApp is the app, not a chat). */
    fun exactApp(ctx: Context, spoken: String): Boolean {
        val k = key(spoken.replace(Regex("""\b(app|application)\b""", RegexOption.IGNORE_CASE), ""))
        return k.length >= 2 && (KNOWN.containsKey(spoken.lowercase(Locale.ROOT).trim()) || installed(ctx).any { key(it.label) == k })
    }

    /** Opens the app; returns what to say. Throws when nothing installed matches. */
    fun open(ctx: Context, spoken: String): String {
        val app = pick(spoken, installed(ctx)) ?: throw IllegalArgumentException("${spoken.trim()} isn't installed on this tablet")
        val launch = ctx.packageManager.getLaunchIntentForPackage(app.pkg) ?: throw IllegalArgumentException("${app.label} can't be opened")
        PinGate.allow(app.pkg)
        ctx.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED))
        return "Opened ${app.label}"
    }
}
