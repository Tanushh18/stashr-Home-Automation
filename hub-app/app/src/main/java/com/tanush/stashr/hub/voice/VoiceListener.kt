package com.tanush.stashr.hub.voice

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.content.ContextCompat
import com.tanush.stashr.hub.core.Api
import com.tanush.stashr.hub.core.Prefs
import java.util.Locale
import kotlin.concurrent.thread

/**
 * "Hey Jarvis" (or "Hey Stashr"): keeps Android's speech recognizer listening in a loop on the tablet; the wake word opens the Jarvis screen. When a sentence starts with the
 * wake word, the rest of it ("hey stashr, tv ki awaaz kam karo") goes to Stashr's assistant, the reply is spoken,
 * and the dashboard is told what was heard. "Hey Stashr" alone opens a second listen for the command.
 * Some recognizers beep at every start; that is Android's and is left as it is.
 */
object VoiceListener {
    const val ACTION_VOICE = "com.tanush.stashr.hub.VOICE"
    // "Hey Jarvis" and the ways a recognizer tends to mishear it.
    private val WAKE = listOf("hey jarvis", "hi jarvis", "ok jarvis", "okay jarvis", "hello jarvis", "hey jervis", "hey javis", "hey jarvish", "hey jarvas",
        "hey jarves", "hey travis", "a jarvis", "jarvis", "jervis", "jarvish", "जार्विस", "हे जार्विस", "hey stashr", "hey stasher", "hey stash", "hi stashr", "hi stasher", "stashr", "stasher", "stash", "स्टैशर", "स्टेशर", "स्टाशर", "हे स्टैशर")

    private val main = Handler(Looper.getMainLooper())
    private var wake: WakeWord? = null

    /** "Hey Jarvis" heard by the on-device detector: a short tone, then the Jarvis screen opens and listens. */
    private fun onWakeWord() {
        if (!active) return
        wokeAt = System.currentTimeMillis()
        // The detector has already let go of the microphone. The Jarvis screen beeps when its recognizer is ready ("speak now").
        // Nothing opened (WhatsApp or LinkedIn has the screen): keep waiting for "Hey Jarvis".
        if (com.tanush.stashr.hub.ui.JarvisActivity.screenTaken()) { wake?.start(); return }
        // Another app in front (YouTube, WhatsApp…): the floating Jarvis listens there, so the command works in that app.
        if (com.tanush.stashr.hub.ui.JarvisBubble.takesWake()) { com.tanush.stashr.hub.ui.JarvisBubble.listen(fromWake = true); return }
        if (!openJarvis("")) wake?.start()
    }
    private var app: Context? = null
    private var recognizer: SpeechRecognizer? = null
    @Volatile private var active = false
    private var awaitingCommand = false
    private var failures = 0
    @Volatile private var lastStatus = "off"

    fun start(ctx: Context) {
        val c = ctx.applicationContext
        main.post {
            app = c
            if (Prefs(c).tabletMode) { lastStatus = "tablet mode"; return@post }
            if (!Prefs(c).voiceOn) { lastStatus = "off"; return@post }
            if (!Prefs(c).jarvisOn) { lastStatus = "Jarvis is switched off"; return@post }
            if (ContextCompat.checkSelfPermission(c, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) { lastStatus = "no microphone permission"; return@post }
            if (!SpeechRecognizer.isRecognitionAvailable(c)) { lastStatus = "not available"; return@post }
            if (Prefs(c).wakeScreenOnly && !screenOn) { lastStatus = "resting (screen off)"; return@post }
            if (active) return@post
            active = true
            // The on-device "Hey Jarvis" detector first. Android's recognizer loop (always busy, beeps on some tablets) only when the
            // detector cannot run here AND it was switched on in the dashboard; otherwise the core is tapped to talk.
            val w = wake ?: try { WakeWord(c) { main.post { onWakeWord() } }.also { wake = it } } catch (e: Throwable) { null }
            w?.stop()           // a detector that stopped itself on a wake is started fresh
            if (w != null && w.start()) { lastStatus = "on"; watchdog(); return@post }
            if (!Prefs(c).wakeLoopFallback) { active = false; lastStatus = "wake word unavailable (tap the core to talk)"; return@post }
            lastStatus = "on"
            listen()
        }
    }

    /**
     * Every 20 s: "Hey Jarvis" must be listening whenever it should be. The detector thread can end (the microphone was lost and
     * could not be reopened, an exception); it used to stay off until the next app start, so "Hey Jarvis" "stopped working".
     */
    private val dog = object : Runnable { override fun run() {
        val c = app ?: return
        val w = wake
        if (active && w != null && !w.isRunning && !com.tanush.stashr.hub.ui.JarvisBubble.busy && System.currentTimeMillis() - wokeAt > 20_000) {
            android.util.Log.w("StashrWake", "detector was not running, starting it again")
            if (!w.start()) lastStatus = "microphone busy"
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
            main.removeCallbacksAndMessages(null)
            try { recognizer?.cancel(); recognizer?.destroy() } catch (e: Exception) { }
            recognizer = null
            lastStatus = "off"
        }
    }

    /** "on", "off", "no microphone permission", "not available" */
    fun status(): String = lastStatus

    /** The detector's best score of the last 2 s (0..1): shown to tune "Hey Jarvis". */
    fun peak(): Float = wake?.recentPeak ?: 0f

    private fun intent() = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-IN")
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "en-IN")
        putExtra("android.speech.extra.EXTRA_ADDITIONAL_LANGUAGES", arrayOf("en-GB", "en-US", "hi-IN"))
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
        putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, app?.packageName)
    }

    private fun listen() {
        val c = app ?: return
        if (!active) return
        try {
            if (recognizer == null) {
                recognizer = SpeechRecognizer.createSpeechRecognizer(c).apply { setRecognitionListener(listener) }
            }
            recognizer?.startListening(intent())
        } catch (e: Exception) { retry() }
    }

    private fun retry(delayMs: Long? = null) {
        if (!active) return
        val wait = delayMs ?: (minOf(5_000L, 500L shl minOf(failures, 4)))   // never deaf for long: at most 5 s between tries
        main.postDelayed({ listen() }, wait)
    }

    private val listener = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) {}
        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onPartialResults(partialResults: Bundle?) {}
        override fun onEvent(eventType: Int, params: Bundle?) {}

        override fun onError(error: Int) {
            when (error) {
                SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> { failures = 0; awaitingCommand = false; retry(250) }
                SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> { lastStatus = "no microphone permission"; active = false }
                SpeechRecognizer.ERROR_RECOGNIZER_BUSY, SpeechRecognizer.ERROR_CLIENT -> {
                    failures++
                    try { recognizer?.destroy() } catch (e: Exception) { }
                    recognizer = null
                    retry()
                }
                else -> { failures++; retry() }
            }
        }

        override fun onResults(results: Bundle?) {
            failures = 0
            val heard = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
            if (awaitingCommand) {
                awaitingCommand = false
                val cmd = heard.firstOrNull()?.trim().orEmpty()
                if (cmd.isNotEmpty()) send(cmd)
                retry(400)
                return
            }
            for (h in heard) {
                val command = afterWake(h) ?: continue
                // "Hey Jarvis" opens the Jarvis screen in talk mode (it takes the microphone); a question said with it is asked at once.
                if (openJarvis(command)) return
                if (command.isEmpty()) {
                    awaitingCommand = true
                    app?.sendBroadcast(Intent(ACTION_VOICE).setPackage(app!!.packageName).putExtra("heard", "").putExtra("reply", "Listening…"))
                    retry(900)
                } else {
                    send(command)
                    retry(400)
                }
                return
            }
            retry(150)
        }
    }

    /**
     * Brings up the Jarvis screen (it stops this loop while it listens). False when Android would not let it open. While LinkedIn or
     * WhatsApp has the screen the wake word is ignored (true: handled, nothing else runs), so it never interrupts a job or a message.
     */
    private fun openJarvis(command: String): Boolean {
        val c = app ?: return false
        if (com.tanush.stashr.hub.ui.JarvisActivity.screenTaken()) return true
        return try {
            com.tanush.stashr.hub.ui.JarvisActivity.open(c, listen = true, ask = command.ifEmpty { null })
        } catch (e: Exception) { false }
    }

    /** The words after the wake word, "" for the wake word alone, or null when the sentence has no wake word. */
    fun afterWake(sentence: String): String? {
        val s = sentence.lowercase(Locale.ROOT).trim()
        for (w in WAKE) {
            val i = s.indexOf(w)
            if (i < 0) continue
            // "stash" must be a word of its own, not part of "stashed".
            val end = i + w.length
            if (end < s.length && s[end].isLetter() && w == "stash") continue
            return s.substring(end).trim().trimStart(',', '.', '!', ' ')
        }
        return null
    }

    private fun send(text: String) {
        val c = app ?: return
        thread {
            val reply = if (com.tanush.stashr.hub.local.LocalMode.offline) com.tanush.stashr.hub.local.LocalMode.answer(c, text) else try {
                val r = Api(c).assistant(text)
                if (r.optString("open") == "today") main.post { c.startActivity(Intent(c, com.tanush.stashr.hub.ui.TodayActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)) }
                r.optString("reply", "Done.")
            } catch (e: Exception) { if (e is java.io.IOException && e !is com.tanush.stashr.hub.core.ApiError) com.tanush.stashr.hub.local.LocalMode.answer(c, text) else e.message ?: "Could not reach Stashr." }
            c.sendBroadcast(Intent(ACTION_VOICE).setPackage(c.packageName).putExtra("heard", text).putExtra("reply", reply))
            // Jarvis answers out loud (in the owner's own voice once it is trained).
            JarvisVoice.say(c, reply)
        }
    }
}
