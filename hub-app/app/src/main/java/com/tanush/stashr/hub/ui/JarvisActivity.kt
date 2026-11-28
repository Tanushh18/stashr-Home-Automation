package com.tanush.stashr.hub.ui

import android.Manifest
import android.animation.ValueAnimator
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.Shader
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.tanush.stashr.hub.core.Api
import com.tanush.stashr.hub.core.Ui
import com.tanush.stashr.hub.voice.JarvisVoice
import com.tanush.stashr.hub.voice.VoiceListener
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * Jarvis, full screen on the tablet: tap the orb and speak (Hindi, English or Hinglish), or type. The answer comes from Stashr
 * (quick rules first, then Jarvis's model on the Oracle server) and is spoken in the owner's own voice once it is trained.
 * "Lock / message / reminder" answers show Yes and No buttons. Hands-free keeps listening after each answer.
 */
class JarvisActivity : Activity() {
    private val main = Handler(Looper.getMainLooper())
    private lateinit var ui: Ui
    private lateinit var orb: Orb
    private lateinit var state: TextView
    private lateinit var log: LinearLayout
    private lateinit var scroll: ScrollView
    private lateinit var confirmRow: LinearLayout
    private lateinit var handsPill: TextView
    private var recognizer: SpeechRecognizer? = null
    private var handsFree = false
    private var busy = false
    private var listenerWasOn = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        ui = Ui(this, dark = true)
        val root = FrameLayout(this).apply { setBackgroundColor(Color.parseColor("#050B14")) }
        root.addView(AuroraView(this).apply { alpha = 0.35f }, FrameLayout.LayoutParams(-1, -1))
        val col = ui.column(14).apply { setPadding(ui.dp(28), ui.dp(22), ui.dp(28), ui.dp(22)) }
        root.addView(col, FrameLayout.LayoutParams(-1, -1))

        val top = ui.row(12).apply { gravity = Gravity.CENTER_VERTICAL }
        top.addView(ui.fill(ui.text("Jarvis", 30f, Color.WHITE, bold = true)))
        handsPill = ui.pill("Hands-free", "mic") { toggleHands() }
        top.addView(handsPill)
        top.addView(ui.pill("Close", null) { finish() })
        col.addView(top)

        // The orb and what Jarvis is doing
        orb = Orb(this).apply { setOnClickListener { if (recognizer == null) listen() else stopListening() } }
        col.addView(FrameLayout(this).apply { addView(orb, FrameLayout.LayoutParams(ui.dp(190), ui.dp(190), Gravity.CENTER)) }, LinearLayout.LayoutParams(-1, ui.dp(200)))
        state = ui.text("Tap the orb and speak", 18f, Color.parseColor("#BFD8FF")).apply { gravity = Gravity.CENTER }
        col.addView(state)

        // The conversation
        log = ui.column(10)
        scroll = ScrollView(this).apply { addView(log); isVerticalScrollBarEnabled = false }
        col.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))

        confirmRow = ui.row(12).apply { visibility = View.GONE; gravity = Gravity.CENTER }
        confirmRow.addView(ui.primary("Yes, do it") { ask("yes") })
        confirmRow.addView(ui.quiet("No") { ask("no") })
        col.addView(confirmRow)

        // Ideas, then typing
        val chips = ui.row(8)
        listOf("Papa kahan hai?", "Sab ghar par hain?", "Mukta ka phone bajao", "TV ki awaaz kam karo", "Arijit ke gaane chalao",
            "Aaj mausam?", "Is mahine kitna kharch hua?", "Koi bill due hai?", "LinkedIn status?", "Servers theek hain?")
            .forEach { s -> chips.addView(ui.pill(s, null) { ask(s) }) }
        col.addView(HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(chips) })
        val inputRow = ui.row(10).apply { gravity = Gravity.CENTER_VERTICAL }
        val input = ui.input("Type to Jarvis…").apply {
            imeOptions = EditorInfo.IME_ACTION_SEND
            setSingleLine(true)
            setOnEditorActionListener { v, _, _ -> val t = v.text.toString(); v.text = ""; ask(t); true }
        }
        inputRow.addView(ui.fill(input))
        inputRow.addView(ui.pill(null, "send", strong = true) { val t = input.text.toString(); input.setText(""); ask(t) })
        col.addView(inputRow)
        setContentView(root)

        bubble("Namaste! Main Jarvis hoon. Poochiye: “Papa kahan hai?”, “TV band karo”, “Is mahine kitna kharch hua?”", mine = false)
        intent?.getStringExtra(EXTRA_ASK)?.let { if (it.isNotBlank()) ask(it) }
        if (intent?.getBooleanExtra(EXTRA_LISTEN, false) == true) main.postDelayed({ listen() }, 400)
    }

    override fun onResume() {
        super.onResume()
        // The "Hey Jarvis" loop shares the microphone: it rests while this screen is open.
        listenerWasOn = VoiceListener.status() == "on"
        if (listenerWasOn) VoiceListener.stop()
    }

    override fun onPause() {
        stopListening()
        JarvisVoice.stop()
        if (listenerWasOn) VoiceListener.start(this)
        super.onPause()
    }

    override fun onDestroy() { main.removeCallbacksAndMessages(null); orb.stop(); super.onDestroy() }

    private fun toggleHands() {
        handsFree = !handsFree
        handsPill.alpha = if (handsFree) 1f else 0.6f
        handsPill.text = if (handsFree) "Hands-free on" else "Hands-free"
        if (handsFree && recognizer == null && !busy) listen()
    }

    private fun setState(s: String, mode: Int) { state.text = s; orb.mode = mode }

    private fun bubble(text: String, mine: Boolean, note: String? = null) {
        val b = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = ui.rounded(if (mine) Color.parseColor("#2A78D6") else Color.parseColor("#1A2A40"), null, 18)
            setPadding(ui.dp(16), ui.dp(10), ui.dp(16), ui.dp(10))
            addView(ui.text(text, 19f, Color.WHITE))
            if (note != null) addView(ui.text(note, 11f, Color.parseColor("#8FA8C8")))
        }
        val lp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { gravity = if (mine) Gravity.END else Gravity.START }
        b.layoutParams = lp
        log.addView(b)
        while (log.childCount > 40) log.removeViewAt(0)
        scroll.post { scroll.fullScroll(View.FOCUS_DOWN) }
    }

    private fun ask(raw: String) {
        val t = raw.trim()
        if (t.isEmpty() || busy) return
        busy = true
        stopListening()
        JarvisVoice.stop()
        confirmRow.visibility = View.GONE
        bubble(t, mine = true)
        setState("Thinking…", Orb.THINKING)
        thread {
            var confirm = false
            var by = ""
            val reply = try {
                val r: JSONObject = Api(this).assistant(t)
                confirm = r.has("confirm")
                by = r.optString("by")
                if (r.optString("open") == "today") main.post { startActivity(Intent(this, TodayActivity::class.java)) }
                r.optString("reply", "Done.")
            } catch (e: com.tanush.stashr.hub.core.ApiError) {
                // 502-504 (or a standby server's 503): Stashr is restarting, e.g. for an update; it is back within a minute or two.
                if (e.status in 502..504) "Stashr's server is restarting. Ask me again in a minute." else e.message ?: "Could not reach Stashr."
            } catch (e: java.io.IOException) { "I can't reach Stashr right now. Check the Wi-Fi, or ask again in a minute." }
            catch (e: Exception) { e.message ?: "Could not reach Stashr." }
            main.post {
                busy = false
                if (isFinishing) return@post
                bubble(reply, mine = false, note = if (by == "jarvis") "Jarvis model" else null)
                confirmRow.visibility = if (confirm) View.VISIBLE else View.GONE
                setState("Speaking…", Orb.SPEAKING)
                JarvisVoice.say(this, reply) {
                    if (isFinishing) return@say
                    setState(if (handsFree) "Listening again…" else "Tap the orb and speak", Orb.IDLE)
                    if (handsFree) main.postDelayed({ if (!busy && !isFinishing) listen() }, 300)
                }
            }
        }
    }

    private fun listen() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) { requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 7); return }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) { setState("Speech recognition is not available. Install the Google app.", Orb.IDLE); return }
        JarvisVoice.stop()
        stopListening()
        val rec = SpeechRecognizer.createSpeechRecognizer(this)
        recognizer = rec
        setState("Listening…", Orb.LISTENING)
        rec.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) { orb.level = ((rmsdB + 2f) / 12f).coerceIn(0f, 1f) }
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() { setState("Thinking…", Orb.THINKING) }
            override fun onEvent(eventType: Int, params: Bundle?) {}
            override fun onPartialResults(partial: Bundle?) {
                partial?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.let { if (it.isNotBlank()) state.text = "“$it”" }
            }
            override fun onError(error: Int) {
                stopListening()
                setState(if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) "I did not hear anything. Tap the orb to try again." else "Tap the orb and speak", Orb.IDLE)
                if (handsFree && error != SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) main.postDelayed({ if (handsFree && !busy && !isFinishing) listen() }, 1500)
            }
            override fun onResults(results: Bundle?) {
                stopListening()
                val said = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                val cmd = VoiceListener.afterWake(said)?.ifEmpty { null } ?: said
                if (cmd.isNotBlank()) ask(cmd) else setState("Tap the orb and speak", Orb.IDLE)
            }
        })
        rec.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "hi-IN")
            putExtra("android.speech.extra.EXTRA_ADDITIONAL_LANGUAGES", arrayOf("en-IN"))
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, packageName)
        })
    }

    private fun stopListening() {
        recognizer?.let { try { it.cancel(); it.destroy() } catch (_: Exception) {} }
        recognizer = null
        orb.level = 0f
    }

    /** The glowing orb: calm when idle, follows the voice while listening, spins while thinking, pulses while speaking. */
    class Orb(ctx: Context) : View(ctx) {
        var mode = IDLE
        var level = 0f
        private var t = 0f
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
        private val anim = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 1000; repeatCount = ValueAnimator.INFINITE
            addUpdateListener { t += 0.016f; invalidate() }
        }
        init { isClickable = true; contentDescription = "Talk to Jarvis" }
        override fun onAttachedToWindow() { super.onAttachedToWindow(); anim.start() }
        override fun onDetachedFromWindow() { anim.cancel(); super.onDetachedFromWindow() }
        fun stop() = anim.cancel()

        override fun onDraw(canvas: Canvas) {
            val cx = width / 2f; val cy = height / 2f; val max = minOf(cx, cy)
            val pulse = when (mode) {
                LISTENING -> 0.78f + 0.2f * level
                SPEAKING -> 0.82f + 0.08f * kotlin.math.sin(t * 9f)
                THINKING -> 0.8f + 0.03f * kotlin.math.sin(t * 4f)
                else -> 0.8f + 0.025f * kotlin.math.sin(t * 2f)
            }
            val r = max * pulse
            val inner = when (mode) { LISTENING -> "#FF8FA3"; THINKING -> "#C9A7FF"; SPEAKING -> "#9FE7FF"; else -> "#9FE7FF" }
            paint.shader = RadialGradient(cx - r * 0.3f, cy - r * 0.3f, r * 1.3f, intArrayOf(Color.parseColor(inner), Color.parseColor("#2A78D6"), Color.parseColor("#0B1F40")), floatArrayOf(0f, 0.55f, 1f), Shader.TileMode.CLAMP)
            canvas.drawCircle(cx, cy, r, paint)
            ring.strokeWidth = max * 0.03f
            ring.color = Color.argb(if (mode == THINKING) 200 else 90, 159, 231, 255)
            val sweep = if (mode == THINKING) 90f else 360f
            canvas.drawArc(cx - max * 0.95f, cy - max * 0.95f, cx + max * 0.95f, cy + max * 0.95f, (t * 240f) % 360f, sweep, false, ring)
        }

        companion object { const val IDLE = 0; const val LISTENING = 1; const val THINKING = 2; const val SPEAKING = 3 }
    }

    companion object {
        const val EXTRA_ASK = "ask"
        const val EXTRA_LISTEN = "listen"
        fun open(ctx: Context, listen: Boolean = false, ask: String? = null) {
            ctx.startActivity(Intent(ctx, JarvisActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(EXTRA_LISTEN, listen).apply { if (ask != null) putExtra(EXTRA_ASK, ask) })
        }
    }
}
