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
    // Talk mode, like a voice chat: after "conversation" starts, Jarvis listens, answers out loud and listens again until ended.
    private var conversation = false
    private var busy = false
    private var turn = 0                                   // answers of an interrupted turn are ignored
    // Each sentence with its audio already being fetched, so the next one is ready the moment the previous ends (no gaps).
    private val speakQueue = java.util.ArrayDeque<Pair<String, java.util.concurrent.Future<ByteArray?>>>()
    private val fetcher = java.util.concurrent.Executors.newFixedThreadPool(3)
    private var bargeRecognizer: SpeechRecognizer? = null           // listens while Jarvis speaks, to be interrupted
    private var spokenNow = ""                                       // what Jarvis is saying (its own echo is ignored)
    private var speakingNow = false
    private var replyDone = true
    private var emptyListens = 0
    private var turnPrivate = false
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
        // Not keyboard-focusable: an Enter key (a hardware keyboard, or adb) must never switch the microphone on by itself.
        handsPill = ui.pill("Start talking", "mic") { toggleConversation() }.apply { isFocusable = false }
        top.addView(handsPill)
        top.addView(ui.pill("Close", null) { finish() }.apply { isFocusable = false })
        col.addView(top)

        // The orb and what Jarvis is doing
        orb = Orb(this).apply { setOnClickListener { tapOrb() }; isFocusable = false }
        val orbBox = FrameLayout(this).apply { addView(orb, FrameLayout.LayoutParams(ui.dp(190), ui.dp(190), Gravity.CENTER)) }
        col.addView(orbBox, LinearLayout.LayoutParams(-1, ui.dp(200)))
        state = ui.text("Tap the orb and talk", 18f, Color.parseColor("#BFD8FF")).apply { gravity = Gravity.CENTER }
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
        // The on-screen keyboard takes half the tablet's height: the orb steps aside so the answers and the text box stay in view.
        root.viewTreeObserver.addOnGlobalLayoutListener {
            val typing = root.height in 1 until (resources.displayMetrics.heightPixels * 0.7).toInt()
            val v = if (typing) View.GONE else View.VISIBLE
            if (orbBox.visibility != v) { orbBox.visibility = v; state.visibility = v }
        }

        bubble("Namaste! Main Jarvis hoon. Poochiye: “Papa kahan hai?”, “TV band karo”, “Is mahine kitna kharch hua?”", mine = false)
        intent?.getStringExtra(EXTRA_ASK)?.let { if (it.isNotBlank()) ask(it) }
        if (intent?.getBooleanExtra(EXTRA_LISTEN, false) == true) main.postDelayed({ startConversation() }, 400)
    }

    override fun onResume() {
        super.onResume()
        // The "Hey Jarvis" loop shares the microphone: it rests while this screen is open.
        listenerWasOn = VoiceListener.status() == "on"
        if (listenerWasOn) VoiceListener.stop()
        if (jarvisOff()) setState(OFF_TEXT, Orb.IDLE) else if (state.text == OFF_TEXT) setState("Tap the orb and talk", Orb.IDLE)
    }

    override fun onPause() {
        // Leaving the screen ends the conversation: the microphone is never left listening in the background.
        if (conversation) endConversation()
        turn++
        stopListening()
        JarvisVoice.stop()
        if (listenerWasOn) VoiceListener.start(this)
        super.onPause()
    }

    override fun onDestroy() { main.removeCallbacksAndMessages(null); stopBarge(); fetcher.shutdownNow(); orb.stop(); super.onDestroy() }

    private fun toggleConversation() { if (conversation) endConversation() else startConversation() }

    private fun jarvisOff() = !com.tanush.stashr.hub.core.Prefs(this).jarvisOn

    private fun startConversation() {
        if (jarvisOff()) { setState(OFF_TEXT, Orb.IDLE); return }
        conversation = true
        emptyListens = 0
        handsPill.text = "End"
        handsPill.alpha = 1f
        if (!busy && !speakingNow) listen()
    }

    private fun endConversation(note: String = "Tap the orb and talk") {
        conversation = false
        handsPill.text = "Start talking"
        handsPill.alpha = 0.8f
        stopListening()
        interruptSpeech()
        setState(note, Orb.IDLE)
    }

    /** The orb: start talking; while Jarvis thinks or speaks, interrupt it and listen; while listening, stop. */
    private fun tapOrb() {
        when {
            speakingNow || busy -> { turn++; busy = false; replyDone = true; interruptSpeech(); if (conversation) listen() else setState("Tap the orb and talk", Orb.IDLE) }
            recognizer != null -> endConversation()
            else -> startConversation()
        }
    }

    private fun interruptSpeech() {
        speakQueue.forEach { it.second.cancel(true) }
        speakQueue.clear()
        speakingNow = false
        spokenNow = ""
        stopBarge()
        JarvisVoice.stop()
    }

    /** One finished sentence of the answer: its audio is fetched right away; it is spoken now, or after the one being spoken. */
    private fun enqueue(sentence: String) {
        val priv = turnPrivate
        val app = applicationContext
        speakQueue.add(sentence to fetcher.submit<ByteArray?> { JarvisVoice.fetch(app, sentence, priv) })
        if (!speakingNow) speakNext()
    }

    private fun speakNext() {
        val item = speakQueue.poll()
        if (item == null) { speakingNow = false; spokenNow = ""; stopBarge(); if (replyDone) afterAnswer(); return }
        speakingNow = true
        spokenNow = (spokenNow + " " + item.first).takeLast(600)
        setState("Speaking… (talk to interrupt)", Orb.SPEAKING)
        if (conversation && bargeRecognizer == null) bargeListen()
        val myTurn = turn
        thread {
            val audio = try { item.second.get(25, java.util.concurrent.TimeUnit.SECONDS) } catch (e: Exception) { null }
            main.post {
                if (myTurn != turn || isFinishing) return@post
                JarvisVoice.play(this, item.first, audio) { if (myTurn == turn && !isFinishing) speakNext() }
            }
        }
    }

    /*
     * Talking over Jarvis: while it speaks (talk mode), the microphone keeps listening. What the tablet hears of its own voice is
     * ignored (most of its words are in what Jarvis is saying); anything else stops Jarvis and becomes the next question.
     */
    private fun bargeListen() {
        if (!conversation || isFinishing || !SpeechRecognizer.isRecognitionAvailable(this)) return
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return
        stopBarge()
        val rec = SpeechRecognizer.createSpeechRecognizer(this)
        bargeRecognizer = rec
        rec.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
            override fun onPartialResults(partial: Bundle?) {
                val heard = partial?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                if (isOwner(heard)) { JarvisVoice.stop(); setState("“$heard”", Orb.LISTENING) }      // stop talking at once, keep listening
            }
            override fun onError(error: Int) {
                if (bargeRecognizer !== rec) return
                stopBarge()
                if (speakingNow && conversation) main.postDelayed({ if (speakingNow && conversation && bargeRecognizer == null) bargeListen() }, 200)
            }
            override fun onResults(results: Bundle?) {
                if (bargeRecognizer !== rec) return
                stopBarge()
                val heard = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                if (isOwner(heard)) { val cmd = VoiceListener.afterWake(heard)?.ifEmpty { null } ?: heard; if (isEnd(cmd)) endConversation("Okay. Tap the orb to talk again.") else ask(cmd) }
                else if (speakingNow && conversation) bargeListen()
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

    private fun stopBarge() {
        bargeRecognizer?.let { try { it.cancel(); it.destroy() } catch (_: Exception) {} }
        bargeRecognizer = null
    }

    /** True when what the microphone heard is the owner talking, not Jarvis's own voice coming back. Pure apart from spokenNow. */
    private fun isOwner(heard: String): Boolean {
        val words = heard.lowercase().split(Regex("""[^\p{L}\p{N}]+""")).filter { it.length > 1 }
        if (words.size < 2) return false
        val said = spokenNow.lowercase().split(Regex("""[^\p{L}\p{N}]+""")).toSet()
        val echo = words.count { it in said }
        return echo * 2 < words.size                       // most of the words are not Jarvis's own
    }

    /** "bas", "stop", "bye", "that's all": ends talk mode. */
    private fun isEnd(cmd: String) = Regex("""^\s*(bas|bas karo|stop|bye|bye jarvis|that'?s all|thank you jarvis|thanks jarvis|ruk jao|band karo)\s*[.!]?\s*$""", RegexOption.IGNORE_CASE).matches(cmd)

    private fun afterAnswer() {
        if (isFinishing) return
        if (conversation) main.postDelayed({ if (conversation && !busy && !speakingNow && !isFinishing) listen() }, 250)
        else setState("Tap the orb and talk", Orb.IDLE)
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
        if (t.isEmpty()) return
        turn++
        val myTurn = turn
        busy = true
        turnPrivate = false
        replyDone = false
        stopListening()
        interruptSpeech()
        if (isEnd(t) && conversation) { endConversation("Okay. Tap the orb to talk again."); return }
        confirmRow.visibility = View.GONE
        bubble(t, mine = true)
        val live = liveBubble()
        setState("Thinking…", Orb.THINKING)
        val split = com.tanush.stashr.hub.voice.Sentences { s -> main.post { if (myTurn == turn) enqueue(s) } }
        thread {
            var streamed = false
            val done = try {
                Api(this).jarvisTalk(t) { line ->
                    if (line.optString("t") == "text") {
                        val piece = line.optString("text")
                        streamed = true
                        main.post { if (myTurn == turn) { live.text = live.text.toString() + piece; scroll.post { scroll.fullScroll(View.FOCUS_DOWN) } } }
                        split.push(piece)
                    }
                }
            } catch (e: com.tanush.stashr.hub.core.ApiError) {
                JSONObject().put("reply", if (e.status in 502..504) "Stashr's server is restarting. Ask me again in a minute." else e.message ?: "Could not reach Stashr.")
            } catch (e: java.io.IOException) { JSONObject().put("reply", "I can't reach Stashr right now. Check the Wi-Fi, or ask again in a minute.") }
            catch (e: Exception) { JSONObject().put("reply", e.message ?: "Could not reach Stashr.") }
            val reply = done?.optString("reply").orEmpty().ifEmpty { "Done." }
            if (done?.optBoolean("private") == true) main.post { if (myTurn == turn) turnPrivate = true }
            if (!streamed) split.push(reply)
            split.flush()
            main.post {
                if (myTurn != turn || isFinishing) return@post
                busy = false
                replyDone = true
                if (!streamed) live.text = reply
                // Switched off on the website: the answer says so; remember it at once and stop listening.
                if (done?.optBoolean("off") == true) { com.tanush.stashr.hub.core.Prefs(this).jarvisOn = false; if (conversation) endConversation(OFF_TEXT) }
                if (done?.optString("open") == "today") startActivity(Intent(this, TodayActivity::class.java))
                confirmRow.visibility = if (done?.has("confirm") == true) View.VISIBLE else View.GONE
                if (!speakingNow && speakQueue.isEmpty()) afterAnswer()
            }
        }
    }

    /** Jarvis's bubble that fills in while the answer is written. */
    private fun liveBubble(): TextView {
        val tv = ui.text("", 19f, Color.WHITE)
        val b = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = ui.rounded(Color.parseColor("#1A2A40"), null, 18)
            setPadding(ui.dp(16), ui.dp(10), ui.dp(16), ui.dp(10))
            addView(tv)
        }
        b.layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { gravity = Gravity.START }
        log.addView(b)
        while (log.childCount > 40) log.removeViewAt(0)
        return tv
    }

    private fun listen() {
        if (jarvisOff()) { if (conversation) endConversation(OFF_TEXT) else setState(OFF_TEXT, Orb.IDLE); return }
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
                val silent = error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
                // Talk mode keeps listening (until "bas / stop / bye", the End button, or leaving the screen); errors retry too.
                if (conversation) { emptyListens++; main.postDelayed({ if (conversation && !busy && !speakingNow && !isFinishing) listen() }, if (silent) 150L else 800L); return }
                if (conversation) endConversation(if (silent) "I didn't hear anything. Tap the orb to talk again." else "Tap the orb and talk")
                else setState("Tap the orb and talk", Orb.IDLE)
            }
            override fun onResults(results: Bundle?) {
                stopListening()
                val said = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                val cmd = VoiceListener.afterWake(said)?.ifEmpty { null } ?: said
                if (cmd.isNotBlank()) { emptyListens = 0; ask(cmd) } else if (conversation) listen() else setState("Tap the orb and talk", Orb.IDLE)
            }
        })
        rec.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "hi-IN")
            putExtra("android.speech.extra.EXTRA_ADDITIONAL_LANGUAGES", arrayOf("en-IN"))
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, packageName)
            // Quicker turns: on-device recognition when the tablet has it, and the question ends after ~0.7 s of silence.
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 700L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 700L)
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
        const val OFF_TEXT = "Jarvis is off (turn it on from the Stashr website)"
        fun open(ctx: Context, listen: Boolean = false, ask: String? = null) {
            ctx.startActivity(Intent(ctx, JarvisActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(EXTRA_LISTEN, listen).apply { if (ask != null) putExtra(EXTRA_ASK, ask) })
        }
    }
}
