package com.tanush.stashr.hub.voice

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.BatteryManager
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import com.tanush.stashr.hub.core.Prefs

/**
 * "Hey Jarvis" on the tablet (Jarvis 2.0). Only the on-device detector listens (voice/WakeWord.kt: openWakeWord's hey_jarvis model
 * on ONNX Runtime): no sound leaves the tablet and no speech recogniser runs until the wake word is heard, and WakeGate makes it
 * strict (a run of high scores, a cooldown, never Jarvis's own voice). The wake word opens the Jarvis screen, which listens for
 * ONE command and is strict about it (voice/TalkWords.accept). Android's recogniser loop, which matched loose words ("travis",
 * "stash") from the TV, is gone. Switched on and off, and its sensitivity chosen, on the tablet dashboard.
 *
 * States, as status() reports them: "on" (standby, waiting for "Hey Jarvis"), "off", "tablet mode", "Jarvis is switched off",
 * "no microphone permission", "resting (screen off)", "resting (battery low)", "wake word unavailable…", "microphone busy".
 * While the Jarvis screen is listening, thinking or speaking it holds the microphone and this rests (it is stopped and started).
 */
object VoiceListener {
    const val ACTION_VOICE = "com.tanush.stashr.hub.VOICE"
    private val main = Handler(Looper.getMainLooper())
    private var wake: WakeWord? = null

    /** "Hey Jarvis" heard by the on-device detector: the Jarvis screen opens and listens for one command. */
    private fun onWakeWord() {
        if (!active) return
        wokeAt = System.currentTimeMillis()
        // The detector has already let go of the microphone. The Jarvis screen beeps when its recognizer is ready ("speak now").
        // Nothing opened (WhatsApp or LinkedIn has the screen): keep waiting for "Hey Jarvis".
        if (com.tanush.stashr.hub.ui.JarvisActivity.screenTaken()) { wake?.start(); return }
        // Another app in front (YouTube, WhatsApp…): the floating Jarvis listens there, so the command works in that app.
        if (com.tanush.stashr.hub.ui.JarvisBubble.takesWake()) { com.tanush.stashr.hub.ui.JarvisBubble.listen(fromWake = true); return }
        if (!openJarvis()) wake?.start()
    }
    private var app: Context? = null
    @Volatile private var active = false
    @Volatile private var lastStatus = "off"

    /** Why "Hey Jarvis" should not listen now, or null (voice/WakeGate.offReason). */
    private fun offReason(c: Context): String? {
        val p = Prefs(c)
        val bm = c.getSystemService(BatteryManager::class.java)
        val pct = try { bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1 } catch (_: Exception) { -1 }
        val charging = try { bm?.isCharging ?: true } catch (_: Exception) { true }
        return WakeGate.offReason(p.tabletMode, p.wakeOn, p.jarvisOn,
            ContextCompat.checkSelfPermission(c, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED,
            p.wakeScreenOnly, screenOn, pct, charging)
    }

    /** Standby: the detector listens for "Hey Jarvis" (when the dashboard switch, Jarvis, the screen and the battery allow). */
    fun start(ctx: Context) {
        val c = ctx.applicationContext
        main.post {
            app = c
            val why = offReason(c)
            if (why != null) {
                lastStatus = why
                // A low battery rests the microphone; it is checked again every few minutes (and starts again once charging).
                if (why == "resting (battery low)") { main.removeCallbacks(recheck); main.postDelayed(recheck, RECHECK_MS) }
                return@post
            }
            val w = wake ?: try { WakeWord(c) { main.post { onWakeWord() } }.also { wake = it } } catch (e: Throwable) { null }
            if (w == null) { active = false; lastStatus = "wake word unavailable (tap the core to talk)"; return@post }
            w.gate.level = WakeGate.Level.of(Prefs(c).wakeLevel)
            if (active && w.isRunning) return@post
            active = true
            w.stop()           // a detector that stopped itself on a wake is started fresh
            // The microphone may be held for a moment (the Jarvis screen letting go of it): the watchdog tries again.
            lastStatus = if (w.start()) "on" else "microphone busy"
            watchdog()
        }
    }

    private val recheck = Runnable { app?.let { start(it) } }

    /**
     * Every 20 s: "Hey Jarvis" must be listening whenever it should be. The detector thread can end (the microphone was lost and
     * could not be reopened, an exception); it used to stay off until the next app start, so "Hey Jarvis" "stopped working".
     * A battery that ran low (unplugged) rests it.
     */
    private val dog = object : Runnable { override fun run() {
        val c = app ?: return
        val w = wake
        if (active && offReason(c) == "resting (battery low)") { active = false; w?.stop(); lastStatus = "resting (battery low)"; main.postDelayed(recheck, RECHECK_MS); return }
        if (active && w != null && !w.isRunning && !com.tanush.stashr.hub.ui.JarvisBubble.busy && System.currentTimeMillis() - wokeAt > 20_000) {
            android.util.Log.w("StashrWake", "detector was not running, starting it again")
            lastStatus = if (w.start()) "on" else "microphone busy"
        }
        main.removeCallbacks(this)
        if (active) main.postDelayed(this, 20_000)
    } }
    @Volatile private var wokeAt = 0L
    private fun watchdog() { main.removeCallbacks(dog); main.postDelayed(dog, 20_000) }

    @Volatile private var screenOn = true
    /** The screen went off or on (HubService). With "only while the screen is on", the microphone follows the screen. */
    fun screen(ctx: Context, on: Boolean) {
        screenOn = on
        if (!Prefs(ctx).wakeScreenOnly) return
        if (on) start(ctx) else { stop(); main.post { lastStatus = "resting (screen off)" } }
    }

    fun stop() {
        main.post {
            active = false
            wake?.stop()
            // Only its own timers: a start() posted right after this stop() must still run.
            main.removeCallbacks(dog); main.removeCallbacks(recheck)
            lastStatus = "off"
        }
    }

    /** The dashboard changed the sensitivity: it applies at once. */
    fun setLevel(ctx: Context, level: WakeGate.Level) {
        Prefs(ctx).wakeLevel = level.key
        main.post { wake?.gate?.level = level }
    }

    /** "on", "off", "no microphone permission", "resting (…)", … */
    fun status(): String = lastStatus

    /** The detector's best score of the last 2 s (0..1): shown to tune "Hey Jarvis". */
    fun peak(): Float = wake?.recentPeak ?: 0f

    /**
     * Brings up the Jarvis screen, listening (it stops this detector while it listens). False when Android would not let it open.
     * While LinkedIn or WhatsApp has the screen the wake word is ignored (true: handled), so it never interrupts a job or a message.
     */
    private fun openJarvis(): Boolean {
        val c = app ?: return false
        if (com.tanush.stashr.hub.ui.JarvisActivity.screenTaken()) return true
        return try {
            com.tanush.stashr.hub.ui.JarvisActivity.open(c, listen = true, byVoice = true)
        } catch (e: Exception) { false }
    }

    private const val RECHECK_MS = 5 * 60_000L

    /** The words after the wake word, "" for the wake word alone, or null when the sentence has no wake word (TalkWords.afterWake). */
    fun afterWake(sentence: String): String? = TalkWords.afterWake(sentence)
}
