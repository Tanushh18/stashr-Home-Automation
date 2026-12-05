package com.tanush.stashr.hub.ui

import android.content.Context
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import com.tanush.stashr.hub.core.Api
import com.tanush.stashr.hub.core.FrontApp
import com.tanush.stashr.hub.core.PinGate
import com.tanush.stashr.hub.core.Prefs
import com.tanush.stashr.hub.core.ScreenAgent
import com.tanush.stashr.hub.voice.JarvisVoice
import com.tanush.stashr.hub.voice.VoiceListener
import kotlin.concurrent.thread

/**
 * A small Jarvis that floats over every other app on the tablet. Tap it (or say "Hey Jarvis" while another app is in front) and
 * speak: the command runs in the app you are in ("next song" in YouTube Music, "open Mukta's chat" and "send hello" in WhatsApp,
 * "play bhakti songs", "scroll down", anything else through the model, core/ScreenAgent.kt). Questions go to Jarvis as usual and
 * the answer is spoken; nothing takes you away from the app.
 *
 * It is an accessibility overlay of Stashr's own accessibility service (no extra permission), shown only while another app is
 * in front, never while WhatsApp sending or job applying drives the screen, and never on a locked tablet.
 */
object JarvisBubble {
    private const val TAG = "StashrBubble"
    private val main = Handler(Looper.getMainLooper())
    private var wm: WindowManager? = null
    private var ctx: Context? = null
    private var orb: Orb? = null
    private var orbLp: WindowManager.LayoutParams? = null
    private var panel: LinearLayout? = null
    private var panelText: TextView? = null
    private var panelButtons: LinearLayout? = null
    private var recognizer: SpeechRecognizer? = null
    @Volatile var busy = false
        private set
    private var pendingConfirm: (() -> String)? = null
    private var hidePanelAt = 0L

    /** The accessibility service connected: the bubble can be drawn from now on. */
    fun attach(service: Context) { ctx = service; wm = service.getSystemService(Context.WINDOW_SERVICE) as WindowManager; main.post { refresh() }; main.removeCallbacks(tick); main.postDelayed(tick, 3000) }

    /** Every 3 s: the tablet locked, an automation took the screen or finished: the bubble follows without an app switch. */
    private val tick = object : Runnable { override fun run() { if (ctx == null) return; refresh(); main.postDelayed(this, 3000) } }
    fun detach() { main.removeCallbacks(tick); main.post { removeAll() }; ctx = null; wm = null }

    /** True when the bubble should be on screen. */
    private fun wanted(c: Context): Boolean {
        val p = Prefs(c)
        if (p.tabletMode || !p.bubbleOn || !p.jarvisOn || !p.voiceOn) return false
        val front = FrontApp.pkg
        if (front.isEmpty() || front == c.packageName || front in LAUNCHERS) return false
        if (JarvisActivity.screenTaken() || PinGate.locked(c)) return false
        return true
    }

    /** Another app came to the front (or Stashr's own screen did). */
    fun onFront() = main.post { refresh() }

    /** True when "Hey Jarvis" should listen here instead of opening the Jarvis screen: another app is in front. */
    fun takesWake(): Boolean { val c = ctx ?: return false; return orb != null && wanted(c) }

    private fun refresh() {
        val c = ctx ?: return
        val want = wanted(c)
        // Locked or an automation started mid-command: stop at once, even if busy.
        if (!want && (PinGate.locked(c) || JarvisActivity.screenTaken())) { if (orb != null) { pendingConfirm = null; busy = false; removeAll(); resumeWake() }; return }
        if (want || busy) showOrb(c) else removeAll()
    }

    private fun removeAll() {
        stopListening()
        orb?.let { try { wm?.removeView(it) } catch (_: Exception) {} }; orb = null
        hidePanel()
    }

    private fun overlayType() = WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY

    private fun showOrb(c: Context) {
        if (orb != null) return
        val d = c.resources.displayMetrics.density
        val size = (64 * d).toInt()
        val lp = WindowManager.LayoutParams(size, size, overlayType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT).apply {
            gravity = Gravity.TOP or Gravity.START
            val prefs = c.getSharedPreferences("stashr-bubble", Context.MODE_PRIVATE)
            x = prefs.getInt("x", c.resources.displayMetrics.widthPixels - size - (12 * d).toInt())
            y = prefs.getInt("y", (c.resources.displayMetrics.heightPixels * 0.45f).toInt())
        }
        val v = Orb(c)
        var downX = 0f; var downY = 0f; var startX = 0; var startY = 0; var moved = false
        v.setOnTouchListener { _, e ->
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> { downX = e.rawX; downY = e.rawY; startX = lp.x; startY = lp.y; moved = false; true }
                MotionEvent.ACTION_MOVE -> {
                    val dx = e.rawX - downX; val dy = e.rawY - downY
                    if (Math.abs(dx) + Math.abs(dy) > 12 * d) moved = true
                    if (moved) { lp.x = (startX + dx).toInt(); lp.y = (startY + dy).toInt(); try { wm?.updateViewLayout(v, lp) } catch (_: Exception) {} ; placePanel() }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (moved) c.getSharedPreferences("stashr-bubble", Context.MODE_PRIVATE).edit().putInt("x", lp.x).putInt("y", lp.y).apply()
                    else tapped()
                    true
                }
                else -> false
            }
        }
        try { wm?.addView(v, lp); orb = v; orbLp = lp } catch (e: Exception) { Log.w(TAG, "bubble not shown: ${e.message}") }
    }

    private fun tapped() {
        val c = ctx ?: return
        if (!wanted(c) && !busy) { refresh(); return }
        when {
            recognizer != null -> { stopListening(); pendingConfirm = null; finish("") }
            busy || JarvisVoice.speaking -> { JarvisVoice.stop(); }
            else -> listen()
        }
    }

    /* ── the little panel next to the bubble ── */

    private fun showPanel(text: String, buttons: List<Pair<String, () -> Unit>> = emptyList(), stayMs: Long = 7000) {
        val c = ctx ?: return
        val d = c.resources.displayMetrics.density
        if (panel == null) {
            val box = LinearLayout(c).apply {
                orientation = LinearLayout.VERTICAL
                background = GradientDrawable().apply { setColor(Color.argb(235, 4, 14, 22)); cornerRadius = 14 * d; setStroke((1.5f * d).toInt(), Hud.CYAN) }
                setPadding((14 * d).toInt(), (10 * d).toInt(), (14 * d).toInt(), (10 * d).toInt())
            }
            box.addView(TextView(c).apply { setText("JARVIS"); setTextColor(Hud.CYAN); textSize = 10f; letterSpacing = 0.25f; typeface = Hud.MONO })
            val t = TextView(c).apply { setTextColor(Color.WHITE); textSize = 16f; maxWidth = (340 * d).toInt(); setPadding(0, (4 * d).toInt(), 0, 0) }
            box.addView(t)
            val row = LinearLayout(c).apply { orientation = LinearLayout.HORIZONTAL; setPadding(0, (8 * d).toInt(), 0, 0) }
            box.addView(row)
            val lp = WindowManager.LayoutParams(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT, overlayType(),
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT).apply { gravity = Gravity.TOP or Gravity.START }
            try { wm?.addView(box, lp) } catch (e: Exception) { return }
            panel = box; panelText = t; panelButtons = row
        }
        panelText?.text = text
        panelButtons?.removeAllViews()
        panelButtons?.visibility = if (buttons.isEmpty()) View.GONE else View.VISIBLE
        for ((label, act) in buttons) panelButtons?.addView(Hud.button(c, label, if (panelButtons!!.childCount == 0) Hud.TEAL else Hud.DIM) { act() },
            LinearLayout.LayoutParams(-2, -2).apply { rightMargin = (10 * d).toInt() })
        placePanel()
        hidePanelAt = if (stayMs > 0) System.currentTimeMillis() + stayMs else Long.MAX_VALUE
        if (stayMs > 0) main.postDelayed({ if (System.currentTimeMillis() >= hidePanelAt && !busy && recognizer == null) hidePanel() }, stayMs)
    }

    private fun placePanel() {
        val p = panel ?: return; val o = orbLp ?: return; val c = ctx ?: return
        val lp = p.layoutParams as? WindowManager.LayoutParams ?: return
        val d = c.resources.displayMetrics.density
        val w = c.resources.displayMetrics.widthPixels
        p.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.AT_MOST), View.MeasureSpec.UNSPECIFIED)
        val pw = p.measuredWidth
        lp.x = if (o.x > w / 2) maxOf(0, o.x - pw - (8 * d).toInt()) else o.x + o.width + (8 * d).toInt()
        lp.y = o.y
        try { wm?.updateViewLayout(p, lp) } catch (_: Exception) {}
    }

    private fun hidePanel() { panel?.let { try { wm?.removeView(it) } catch (_: Exception) {} }; panel = null; panelText = null; panelButtons = null }

    /* ── listening ── */

    /** Starts listening (from a tap, or from "Hey Jarvis" while another app is in front). */
    fun listen(fromWake: Boolean = false) {
        val c = ctx ?: return
        main.post {
            if (recognizer != null) return@post
            if (orb == null) showOrb(c)
            busy = true
            JarvisVoice.stop()
            VoiceListener.stop()                       // the wake detector lets go of the microphone first
            orb?.mode = Orb.LISTENING
            showPanel(if (pendingConfirm != null) "Say yes or no" else "Listening…", stayMs = 0)
            main.postDelayed({ startRecognizer(c, beep = true) }, 250)
        }
    }

    private fun startRecognizer(c: Context, beep: Boolean) {
        if (!SpeechRecognizer.isRecognitionAvailable(c)) { finish("Speech recognition isn't available."); return }
        val rec = try { SpeechRecognizer.createSpeechRecognizer(c) } catch (e: Exception) { finish("I can't use the microphone right now."); return }
        recognizer = rec
        var heard = false; var start = System.currentTimeMillis(); var retries = 0
        rec.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) { if (beep) beep() }
            override fun onBeginningOfSpeech() { heard = true }
            override fun onRmsChanged(rmsdB: Float) { orb?.level = ((rmsdB + 2f) / 12f).coerceIn(0f, 1f) }
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() { orb?.mode = Orb.THINKING }
            override fun onEvent(eventType: Int, params: Bundle?) {}
            override fun onPartialResults(partial: Bundle?) {
                partial?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.takeIf { it.isNotBlank() }?.let { panelText?.text = "“$it”" }
            }
            override fun onError(error: Int) {
                if (recognizer !== rec) return
                // Google's instant "no match" before anyone could speak: listen again (a few times).
                if (!heard && System.currentTimeMillis() - start < 1500 && retries < 3 && (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY || error == SpeechRecognizer.ERROR_CLIENT)) {
                    retries++; start = System.currentTimeMillis()
                    main.postDelayed({ if (recognizer === rec) try { rec.cancel(); rec.startListening(intent(c)) } catch (_: Exception) { stopListening(); finish("") } }, 120)
                    return
                }
                stopListening()
                if (pendingConfirm != null) { pendingConfirm = null; finish("Okay, not sent.") } else finish("")
            }
            override fun onResults(results: Bundle?) {
                if (recognizer !== rec) return
                stopListening()
                val list = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
                val said = (VoiceListener.afterWake(list.firstOrNull().orEmpty())?.ifEmpty { null } ?: list.firstOrNull().orEmpty()).trim()
                if (said.isEmpty()) { finish(""); return }
                handle(c, said, fromBubble = true)
            }
        })
        try { rec.startListening(intent(c)) } catch (e: Exception) { stopListening(); finish("") }
    }

    private fun intent(c: Context) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-IN")
        putExtra("android.speech.extra.EXTRA_ADDITIONAL_LANGUAGES", arrayOf("hi-IN", "en-US"))
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
        putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, c.packageName)
        putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 900L)
        putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 900L)
    }

    private fun stopListening() {
        recognizer?.let { try { it.cancel(); it.destroy() } catch (_: Exception) {} }
        recognizer = null
        orb?.level = 0f
    }

    private fun beep() { try { android.media.ToneGenerator(android.media.AudioManager.STREAM_MUSIC, 60).startTone(android.media.ToneGenerator.TONE_PROP_ACK, 110) } catch (_: Exception) {} }

    /* ── doing it ── */

    /** Runs a command said (or typed) to the bubble. Also used by the Jarvis screen for WhatsApp and "play …" commands. */
    fun handle(c: Context, said: String) = handle(c, said, fromBubble = false)

    private fun handle(c: Context, said: String, fromBubble: Boolean) {
        // Only the bubble's own listen right after the question answers it; anything else drops the question.
        val confirm = if (fromBubble) pendingConfirm else null
        pendingConfirm = null
        if (confirm != null) {
            val yes = Regex("""^\s*(yes|yeah|yep|yes please|haan|haan ji|ha|han|ji|ji haan|ok|okay|send|send it|bhejo|bhej do|haan bhejo|kar do|do it|sure|go ahead|press it|yes send it)\s*[.!]?\s*$""", RegexOption.IGNORE_CASE).matches(said)
            if (yes) { work(c, "") { confirm() } } else finish("Okay, not sent.")
            return
        }
        if (Regex("""^\s*(cancel|stop|nothing|never ?mind|bas|kuch nahi|no)\s*$""", RegexOption.IGNORE_CASE).matches(said)) { finish("Okay."); return }
        work(c, said) {
            val r = ScreenAgent.run(c, said) { s -> main.post { panelText?.text = s } }
            if (r.jarvis) askJarvis(c, said)
            else { if (r.confirm != null) pendingConfirm = r.confirm; r.reply }
        }
    }

    private fun work(c: Context, said: String, job: () -> String) {
        busy = true
        main.post { if (orb == null) showOrb(c); orb?.mode = Orb.THINKING; showPanel(if (said.isEmpty()) "…" else "“$said”", stayMs = 0) }
        thread(name = "jarvis-bubble") {
            val reply = try { job() } catch (e: Exception) { e.message ?: "That didn't work." }
            main.post { finish(reply) }
        }
    }

    /** A question for Jarvis (not about the screen): the usual answer, spoken; what it does on the tablet happens here too. */
    private fun askJarvis(c: Context, said: String): String {
        val done = try { Api(c).jarvisTalk(said) { } } catch (e: Exception) { null } ?: return "I can't reach Stashr right now."
        done.optJSONObject("local")?.let { l ->
            try { main { com.tanush.stashr.hub.core.TabletActions.run(c, l.optString("type"), l.optJSONObject("args")?.optString("action").orEmpty()) } } catch (e: Exception) { return e.message ?: "That didn't work." }
        }
        return done.optString("reply").ifEmpty { "Done." }
    }

    private fun <T> main(block: () -> T): T {
        val latch = java.util.concurrent.CountDownLatch(1); var v: Any? = null; var err: Exception? = null
        main.post { try { v = block() } catch (e: Exception) { err = e }; latch.countDown() }
        latch.await(10, java.util.concurrent.TimeUnit.SECONDS)
        err?.let { throw it }
        @Suppress("UNCHECKED_CAST") return v as T
    }

    /** The answer: shown and spoken; a question with Yes/No buttons listens once for the answer. */
    private fun finish(reply: String) {
        val c = ctx
        orb?.mode = Orb.IDLE; orb?.level = 0f
        if (reply.isBlank() || c == null) {
            busy = false
            hidePanel(); resumeWake(); main.post { refresh() }; return
        }
        val waiting = pendingConfirm != null
        showPanel(reply, if (waiting) listOf("Yes" to { stopListening(); JarvisVoice.stop(); val f = pendingConfirm; pendingConfirm = null; if (f != null) work(c, "") { f() } }, "Cancel" to { stopListening(); pendingConfirm = null; finish("Okay, not sent.") }) else emptyList(),
            stayMs = if (waiting) 20_000 else 7_000)
        busy = waiting
        orb?.mode = Orb.SPEAKING
        JarvisVoice.say(c, reply) {
            orb?.mode = Orb.IDLE
            if (pendingConfirm != null) listen() else { busy = false; resumeWake(); refresh() }
        }
        // No answer to "Send it?" within 20 s: not sent.
        if (waiting) main.postDelayed({ if (pendingConfirm != null && recognizer == null) { pendingConfirm = null; busy = false; hidePanel(); resumeWake() } }, 25_000)
    }

    private fun resumeWake() { ctx?.let { c -> main.postDelayed({ if (!busy && recognizer == null) VoiceListener.start(c) }, 300) } }

    /** Home screens: the bubble is for apps, not for the launcher. */
    private val LAUNCHERS = setOf("com.sec.android.app.launcher", "com.google.android.apps.nexuslauncher", "com.android.launcher3", "com.android.settings")

    /** The bubble itself: Jarvis's core, small. */
    class Orb(c: Context) : View(c) {
        var mode = IDLE; set(v) { field = v; invalidate() }
        var level = 0f; set(v) { field = v; invalidate() }
        private val p = Paint(Paint.ANTI_ALIAS_FLAG)
        private var spin = 0f
        override fun onDraw(cv: Canvas) {
            val w = width.toFloat(); val r = w / 2f
            val col = when (mode) { LISTENING -> Hud.TEAL; THINKING -> Hud.AMBER; SPEAKING -> Hud.CYAN; else -> Hud.CYAN }
            p.style = Paint.Style.FILL; p.color = Color.argb(220, 2, 10, 18); cv.drawCircle(r, r, r - 2, p)
            p.style = Paint.Style.STROKE; p.strokeWidth = w * 0.06f; p.color = col
            val inset = w * 0.12f
            cv.drawArc(RectF(inset, inset, w - inset, w - inset), spin, 270f, false, p)
            p.style = Paint.Style.FILL; p.color = col
            cv.drawCircle(r, r, w * (0.14f + 0.12f * level), p)
            if (mode != IDLE) { spin = (spin + 9f) % 360f; postInvalidateDelayed(40) }
        }
        companion object { const val IDLE = 0; const val LISTENING = 1; const val THINKING = 2; const val SPEAKING = 3 }
    }
}
