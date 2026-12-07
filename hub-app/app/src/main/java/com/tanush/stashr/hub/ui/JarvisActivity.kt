package com.tanush.stashr.hub.ui

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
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
import com.tanush.stashr.hub.core.PinGate
import com.tanush.stashr.hub.core.Ui
import com.tanush.stashr.hub.voice.JarvisVoice
import com.tanush.stashr.hub.voice.TalkWords
import com.tanush.stashr.hub.voice.VoiceListener
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * Jarvis, full screen on the tablet, in a robotic HUD look (JarvisHud.kt): say "Hey Jarvis" or tap the core and speak, or type. The answer comes from Stashr
 * (quick rules first, then Jarvis's model on the Oracle server) and is spoken in the owner's own voice once it is trained.
 * "Lock / message / reminder" answers show Yes and No buttons. After an answer the microphone stays open for ONE follow-up, then
 * closes by itself (the header shows MIC ON / WAKE WORD ONLY / MIC OFF). While Jarvis speaks, only "ruko / pause", "stop / bas",
 * "continue", "Jarvis, …" and a sentence that starts by interrupting ("wait, no, tell me the second point") count; the TV and
 * other voices in the room no longer cut it off. Cut off, the answer's request to the server is closed, so the server stops too.
 * After a "Hey Jarvis" (voice/WakeGate.kt) the one command is held to the stricter follow-up rule (voice/TalkWords.accept).
 * The Summaries button shows the Quick Look tables (read-only Stashr summaries); "Back to Jarvis" returns here.
 */
class JarvisActivity : Activity() {
    private val main = Handler(Looper.getMainLooper())
    private lateinit var ui: Ui
    private lateinit var orb: Reactor
    private lateinit var clock: TextView
    private lateinit var tiles: LinearLayout
    private lateinit var idleShade: FrameLayout
    private lateinit var idleClock: TextView
    private lateinit var idleLine: TextView
    private var lastTouch = System.currentTimeMillis()
    private var hudStatus = "ALL SYSTEMS NOMINAL"
    private lateinit var state: TextView
    private lateinit var log: LinearLayout
    private lateinit var scroll: ScrollView
    private lateinit var confirmRow: LinearLayout
    private lateinit var handsPill: TextView
    private var recognizer: SpeechRecognizer? = null
    private var quickLookRecognizer: SpeechRecognizer? = null
    private var quickLookMic: TextView? = null
    private var quickLookListening = false
    private var quickLookShown = false
    // The answer being fetched now (closing it tells the server to stop) and the turn it belongs to.
    private var talkCall: Api.TalkCall? = null
    private var talkTurn = -1
    // Jarvis went quiet because someone started talking over it: the rest of the sentence decides (ask, pause, stop or carry on).
    private var bargeHeld = false
    // Opened by "Hey Jarvis" (not a tap): the command after it must be clearly said (TalkWords.accept's follow-up rule).
    private var strictListen = false
    // Talk mode, like a voice chat: after "conversation" starts, Jarvis listens, answers out loud and listens again until ended.
    private var conversation = false
    private var busy = false
    private var turn = 0                                   // answers of an interrupted turn are ignored
    // Each sentence with its audio already being fetched, so the next one is ready the moment the previous ends (no gaps).
    private val speakQueue = java.util.ArrayDeque<Spoken>()
    /** One sentence waiting to be said: its audio (being fetched) and what puts its text on screen when it starts. */
    private class Spoken(val first: String, val second: java.util.concurrent.Future<ByteArray?>, val show: () -> Unit)
    // The answer's panel: its text appears sentence by sentence as each one is SPOKEN (not as it is written), so the voice and
    // the words on screen go together like a person talking. `liveFull` is the whole answer, shown at once if speech is cut.
    private var liveText: TextView? = null
    private var liveFull = StringBuilder()
    // Listening: when it began, whether speech was heard, quick retries for Google's instant "no match", beep when ready.
    private var listenStart = 0L
    private var heardSpeech = false
    private var quickRetries = 0
    private var beepWhenReady = false
    // The tablet PIN (core/PinGate.kt): the pad over the HUD, what it is doing, the first entry of a new PIN.
    private var pinPad: FrameLayout? = null
    private var pinMode = PIN_UNLOCK
    private val pinEntry = StringBuilder()
    private var pinFirst = ""
    private lateinit var pinDots: TextView
    private lateinit var pinMsg: TextView
    private lateinit var lockBtn: TextView
    private val fetcher = java.util.concurrent.Executors.newFixedThreadPool(3)
    private var bargeRecognizer: SpeechRecognizer? = null           // listens while Jarvis speaks, to be interrupted
    private var spokenNow = ""                                       // what Jarvis is saying (its own echo is ignored)
    private var speakingNow = false
    private var replyDone = true
    private var emptyListens = 0
    private var errorsInRow = 0
    private var followUpListen = false                 // a listen after an answer (no wake word): stricter about what counts
    private var turnPrivate = false
    // What was left to say when "ruko / pause" was heard, and the turn it belongs to ("continue" says it).
    private val paused = ArrayList<String>()
    private var pausedTurn = -1
    private var currentSentence = ""
    private lateinit var micLabel: TextView
    private lateinit var rootView: FrameLayout
    // Online English (India) first: it understands Hinglish ("papa kahan hai") far better than the offline English (US) pack,
    // which turned Hindi words into English ones. The offline pack is used for 3 minutes after a network error, so a Wi-Fi
    // hiccup never leaves Jarvis deaf; a tablet without the pack (error 12/13) stays online.
    private var offlineUntil = 0L
    private var noOfflinePack = false
    private val offlineOk get() = !noOfflinePack && System.currentTimeMillis() < offlineUntil

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        ui = Ui(this, dark = true)
        val root = FrameLayout(this).apply { setBackgroundColor(Hud.BG) }
        rootView = root
        root.addView(HudBackdrop(this), FrameLayout.LayoutParams(-1, -1))
        val col = ui.column(14).apply { setPadding(ui.dp(36), ui.dp(26), ui.dp(36), ui.dp(24)) }
        root.addView(col, FrameLayout.LayoutParams(-1, -1))

        // Header: name, link status and clock
        val top = ui.row(12).apply { gravity = Gravity.CENTER_VERTICAL }
        val titles = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        titles.addView(Hud.label(this, "J.A.R.V.I.S.", 28f, Hud.CYAN, 0.32f).apply { setTypeface(Hud.MONO, android.graphics.Typeface.BOLD) })
        titles.addView(Hud.label(this, "STASHR SYSTEMS  //  VOICE INTERFACE", 11f, Hud.DIM, 0.2f).apply { setPadding(0, ui.dp(4), 0, 0) })
        top.addView(ui.fill(titles))
        clock = Hud.label(this, "", 13f, Hud.DIM, 0.15f)
        top.addView(clock)
        // Always visible: whether the microphone is open right now.
        micLabel = Hud.label(this, "", 11f, Hud.DIM, 0.15f).apply { setPadding(ui.dp(10), 0, ui.dp(10), 0) }
        top.addView(micLabel)
        handsPill = Hud.button(this, "Start talking") { toggleConversation() }
        top.addView(handsPill)
        top.addView(Hud.button(this, "Apps", Hud.CYAN) { startActivity(Intent(this, LauncherActivity::class.java)) })
        // The Quick Look tables (today, home and devices, rooms, servers): read-only summaries.
        top.addView(Hud.button(this, "Summaries", Hud.DIM) { showQuickLook() })
        // Tablet mode: Stashr off, the tablet's own launcher back (asks first).
        top.addView(Hud.button(this, "Tablet mode", Hud.DIM) { TabletModeActivity.confirmEnter(this) })
        // SET PIN (no PIN yet) / LOCK (open) / LOCKED. Press and hold while open: change or remove the PIN.
        lockBtn = Hud.button(this, "Set PIN", Hud.DIM) { lockPressed() }.apply { setOnLongClickListener { pinOptions(); true } }
        top.addView(lockBtn)
        // Jarvis is the only screen: the old dashboard (settings, switches) opens with a long press on the J.A.R.V.I.S. title.
        titles.setOnLongClickListener { startActivity(Intent(this, DashboardActivity::class.java).putExtra(DashboardActivity.EXTRA_STAY, true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)); true }
        col.addView(top)
        // Below the header: live tiles on the left, the core and the conversation on the right.
        val body = ui.row(20).apply { gravity = Gravity.TOP }
        tiles = ui.column(12)
        val tileScroll = ScrollView(this).apply { addView(tiles); isVerticalScrollBarEnabled = false }
        body.addView(tileScroll, LinearLayout.LayoutParams(ui.dp(290), -1))
        val mainCol = ui.column(14)
        body.addView(mainCol, LinearLayout.LayoutParams(0, -1, 1f))
        col.addView(body, LinearLayout.LayoutParams(-1, 0, 1f))
        main.post(object : Runnable { override fun run() {
            clock.text = java.text.SimpleDateFormat("HH:mm:ss  ·  EEE d MMM", java.util.Locale.ENGLISH).format(java.util.Date()).uppercase()
            idleClock.text = java.text.SimpleDateFormat("HH:mm", java.util.Locale.ENGLISH).format(java.util.Date())
            idleLine.text = hudStatus
            val listening = recognizer != null || bargeRecognizer != null
            micLabel.text = TalkWords.micLine(listening, VoiceListener.status() == "on")
            micLabel.setTextColor(if (listening) Hud.AMBER else Hud.DIM)
            refreshLockLabel()
            val quiet = !conversation && !busy && !speakingNow && System.currentTimeMillis() - lastTouch > 90_000
            if (quiet && idleShade.visibility != View.VISIBLE) idleShade.visibility = View.VISIBLE
            if ((System.currentTimeMillis() / 1000) % 30 == 0L) refreshHud()
            if (!isFinishing) main.postDelayed(this, 1000)
        } })

        // The reactor and what Jarvis is doing
        orb = Reactor(this).apply { setOnClickListener { tapOrb() }; isFocusable = false }
        val orbBox = FrameLayout(this).apply { addView(orb, FrameLayout.LayoutParams(ui.dp(250), ui.dp(250), Gravity.CENTER)) }
        mainCol.addView(orbBox, LinearLayout.LayoutParams(-1, ui.dp(256)))
        state = Hud.label(this, "SAY \u201CHEY JARVIS\u201D OR TAP THE CORE", 15f, Hud.CYAN, 0.16f).apply { gravity = Gravity.CENTER }
        mainCol.addView(state)

        // The conversation
        log = ui.column(10)
        scroll = ScrollView(this).apply { addView(log); isVerticalScrollBarEnabled = false; isFillViewport = true }
        mainCol.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))

        confirmRow = ui.row(12).apply { visibility = View.GONE; gravity = Gravity.CENTER }
        confirmRow.addView(Hud.button(this, "Yes, do it", Hud.TEAL) { ask("yes") })
        confirmRow.addView(Hud.button(this, "No", Hud.DIM) { ask("no") })
        mainCol.addView(confirmRow)

        // Ideas, then typing
        val chips = ui.row(8)
        listOf("Where is Papa?", "Is everyone home?", "Ring Mukta's phone", "Turn the TV volume down", "Play some music",
            "What's the weather today?", "How much did I spend this month?", "Any bills due?", "LinkedIn status?", "Are the servers okay?")
            .forEach { s -> chips.addView(Hud.button(this, s, Hud.DIM) { ask(s) }.apply { isAllCaps = false; text = s; letterSpacing = 0.04f }) }
        mainCol.addView(HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(chips) })
        val inputRow = ui.row(10).apply { gravity = Gravity.CENTER_VERTICAL }
        val input = ui.input("Type a command…").apply {
            imeOptions = EditorInfo.IME_ACTION_SEND
            setSingleLine(true)
            typeface = Hud.MONO
            setTextColor(Hud.TEXT); setHintTextColor(Hud.DIM)
            background = Hud.panel(this@JarvisActivity)
            setPadding(ui.dp(16), ui.dp(12), ui.dp(16), ui.dp(12))
            setOnEditorActionListener { v, _, _ -> val t = v.text.toString(); v.text = ""; ask(t); true }
        }
        inputRow.addView(ui.fill(input))
        inputRow.addView(Hud.button(this, "Send") { val t = input.text.toString(); input.setText(""); ask(t) })
        mainCol.addView(inputRow)
        // Idle: after a quiet minute and a half the screen dims to the core, the clock and one status line.
        idleShade = FrameLayout(this).apply {
            setBackgroundColor(Color.argb(200, 0, 0, 0)); visibility = View.GONE; isClickable = true
            setOnClickListener { wakeUp() }
            addView(Hud.label(this@JarvisActivity, "", 64f, Hud.CYAN, 0.1f).also { idleClock = it }.apply { gravity = Gravity.CENTER },
                FrameLayout.LayoutParams(-1, -2, Gravity.CENTER).apply { bottomMargin = ui.dp(60) })
            addView(Hud.label(this@JarvisActivity, "", 16f, Hud.DIM, 0.18f).also { idleLine = it }.apply { gravity = Gravity.CENTER },
                FrameLayout.LayoutParams(-1, -2, Gravity.CENTER).apply { topMargin = ui.dp(70) })
        }
        root.addView(idleShade, FrameLayout.LayoutParams(-1, -1))
        setContentView(root)
        refreshHud()
        poke()
        // The on-screen keyboard takes half the tablet's height: the core steps aside so the answers and the text box stay in view.
        root.viewTreeObserver.addOnGlobalLayoutListener {
            val typing = root.height in 1 until (resources.displayMetrics.heightPixels * 0.7).toInt()
            val v = if (typing) View.GONE else View.VISIBLE
            if (orbBox.visibility != v) { orbBox.visibility = v; state.visibility = v }
        }
        bubble("Good ${greeting()}. All systems are online. How can I help?", mine = false)
        strictListen = intent?.getBooleanExtra(EXTRA_WAKE, false) == true
        intent?.getStringExtra(EXTRA_ASK)?.let { if (it.isNotBlank()) {
            if (intent?.getBooleanExtra(EXTRA_LISTEN, false) == true) { conversation = true; handsPill.text = "END"; wakeLoop(false) }
            ask(it)
        } }
        if (intent?.getBooleanExtra(EXTRA_LISTEN, false) == true && intent?.getStringExtra(EXTRA_ASK).isNullOrBlank()) main.postDelayed({ startConversation() }, 120)
        if (intent?.getBooleanExtra(EXTRA_PIN, false) == true && PinGate.locked(this)) main.post { showPin(PIN_UNLOCK) }
    }

    /**
     * Quick Look: read-only Stashr summaries in tables, and one typed-out command at a time (tap its Jarvis button; the reply is shown
     * as text, never spoken). Opened with the Summaries button; "Back to Jarvis" (or "Hey Jarvis") returns to the voice screen.
     */
    private fun showQuickLook() {
        if (quickLookShown) return
        if (pinPad != null || PinGate.locked(this)) return            // locked: the PIN pad stays in front
        if (conversation) endConversation()
        turn++; busy = false; talkCall?.cancel(); interruptSpeech(); stopListening()
        quickLookShown = true
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(24, 24, 24, 24)
            setBackgroundColor(Color.rgb(5, 13, 22))
        }
        val title = TextView(this).apply {
            text = "J.A.R.V.I.S.  //  STASHR QUICK LOOK"
            textSize = 24f
            setTextColor(Color.rgb(75, 220, 245))
            typeface = android.graphics.Typeface.MONOSPACE
        }
        root.addView(title)
        val subtitle = TextView(this).apply {
            text = "Live Stashr summaries · tap Jarvis for one command · text replies only"
            textSize = 13f
            setTextColor(Color.LTGRAY)
            setPadding(0, 8, 0, 16)
        }
        root.addView(subtitle)
        val controls = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        var commandBusy = false
        val answer = TextView(this).apply {
            text = "Tap the Jarvis orb to speak. Replies appear here as text only."
            textSize = 16f
            setTextColor(Color.WHITE)
            setPadding(12, 18, 12, 18)
            setBackgroundColor(Color.rgb(12, 28, 42))
        }
        val mic = TextView(this).apply {
            text = "  TAP JARVIS TO SPEAK  "
            textSize = 14f
            setTextColor(Color.WHITE)
            setPadding(16, 12, 16, 12)
            gravity = Gravity.CENTER
            text = "J.A.R.V.I.S.\nTAP TO SPEAK"
            setBackground(android.graphics.drawable.GradientDrawable().apply {
                shape = android.graphics.drawable.GradientDrawable.OVAL
                setColor(Color.rgb(12, 62, 82))
                setStroke(3, Color.rgb(75, 220, 245))
            })
            layoutParams = LinearLayout.LayoutParams(112, 112)
        }
        val refresh = TextView(this).apply {
            text = "  REFRESH  "
            textSize = 14f
            setTextColor(Color.WHITE)
            setPadding(16, 12, 16, 12)
            setBackgroundColor(Color.rgb(20, 80, 105))
        }
        val home = TextView(this).apply {
            text = if (com.tanush.stashr.hub.core.Prefs(this@JarvisActivity).jarvisHome) "  HOME SCREEN: FIXED  " else "  FIX AS HOME SCREEN  "
            textSize = 14f
            setTextColor(Color.WHITE)
            setPadding(16, 12, 16, 12)
            setBackgroundColor(Color.rgb(30, 75, 65))
            setOnClickListener {
                val p = com.tanush.stashr.hub.core.Prefs(this@JarvisActivity)
                p.jarvisHome = true
                text = "  HOME SCREEN: FIXED  "
            }
        }
        quickLookMic = mic
        val back = TextView(this).apply {
            text = "  BACK TO JARVIS  "
            textSize = 14f
            setTextColor(Color.WHITE)
            setPadding(16, 12, 16, 12)
            setBackgroundColor(Color.rgb(20, 60, 90))
            setOnClickListener { leaveQuickLook() }
        }
        controls.addView(back)
        controls.addView(mic)
        controls.addView(refresh)
        controls.addView(home)
        root.addView(controls)
        root.addView(answer)
        val status = TextView(this).apply {
            text = "Loading Stashr summaries…"
            textSize = 14f
            setTextColor(Color.LTGRAY)
            setPadding(0, 16, 0, 16)
        }
        root.addView(status)
        val content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val scroll = ScrollView(this).apply {
            isFillViewport = true
            addView(content)
        }
        root.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        setContentView(root)

        fun row(label: String, value: String) {
            val line = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; setPadding(8, 8, 8, 8) }
            line.addView(TextView(this).apply {
                text = label
                textSize = 13f
                setTextColor(Color.rgb(80, 210, 230))
            }, LinearLayout.LayoutParams(0, -2, 0.38f))
            line.addView(TextView(this).apply {
                text = value
                textSize = 13f
                setTextColor(Color.WHITE)
            }, LinearLayout.LayoutParams(0, -2, 0.62f))
            content.addView(line)
            val divider = View(this).apply { setBackgroundColor(Color.rgb(35, 55, 70)) }
            content.addView(divider, LinearLayout.LayoutParams(-1, 1))
        }
        fun table(name: String, data: JSONObject) {
            val heading = TextView(this).apply {
                text = name.uppercase()
                textSize = 16f
                setTextColor(Color.rgb(75, 220, 245))
                setPadding(0, 22, 0, 8)
                typeface = android.graphics.Typeface.MONOSPACE
            }
            content.addView(heading)
            val keys = data.keys()
            var any = false
            while (keys.hasNext()) {
                val key = keys.next()
                val value = data.opt(key)
                val shown = when (value) {
                    null, JSONObject.NULL -> "—"
                    is JSONObject -> value.toString()
                    is org.json.JSONArray -> value.toString()
                    else -> value.toString()
                }
                row(key.replace(Regex("([a-z])([A-Z])"), "$1 $2"), shown.take(500))
                any = true
            }
            if (!any) row("Status", "No summary data returned")
        }
        fun load() {
            status.text = "Refreshing…"
            content.removeAllViews()
            thread {
                val results = linkedMapOf<String, JSONObject>()
                var error: String? = null
                try {
                    val api = Api(applicationContext)
                    results["TODAY"] = api.today()
                    results["HOME & DEVICES"] = api.dashboard()
                    results["ROOM STATUS"] = api.roomLive()
                    results["SERVER MANAGER · LIVE SPECS"] = api.get("/home/agent/jarvis/hud").optJSONObject("servers")?.optJSONObject("oracleSpecs") ?: JSONObject()
                } catch (e: Exception) { error = e.message ?: "Could not reach Stashr" }
                main.post {
                    status.text = if (error == null) "Updated just now · microphone off" else "Some summaries unavailable: $error"
                    results.forEach { (name, data) -> table(name, data) }
                    if (results.isEmpty()) row("Connection", error ?: "No data")
                }
            }
        }
        refresh.setOnClickListener { load() }
        mic.setOnClickListener {
            if (commandBusy) return@setOnClickListener
            if (quickLookListening) {
                try { quickLookRecognizer?.cancel(); quickLookRecognizer?.destroy() } catch (_: Exception) {}
                quickLookRecognizer = null
                quickLookListening = false
                mic.text = "  TAP JARVIS TO SPEAK  "
                status.text = "Listening cancelled. Tap Jarvis when ready."
                wakeLoop(true)
                return@setOnClickListener
            }
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 71)
                status.text = "Allow microphone permission, then tap Jarvis again."
                return@setOnClickListener
            }
            if (!SpeechRecognizer.isRecognitionAvailable(this)) {
                status.text = "Speech recognition is unavailable on this tablet."
                return@setOnClickListener
            }
            try {
                quickLookRecognizer?.destroy()
                VoiceListener.stop()                        // the "Hey Jarvis" detector lets go of the microphone while this one listens
                val rec = SpeechRecognizer.createSpeechRecognizer(this)
                quickLookRecognizer = rec
                quickLookListening = true
                mic.text = "  LISTENING… TAP TO CANCEL  "
                status.text = "Listening for one complete command…"
                rec.setRecognitionListener(object : RecognitionListener {
                    override fun onReadyForSpeech(params: Bundle?) { status.text = "Speak now — one command only." }
                    override fun onBeginningOfSpeech() { status.text = "Hearing you…" }
                    override fun onRmsChanged(rmsdB: Float) {}
                    override fun onBufferReceived(buffer: ByteArray?) {}
                    override fun onEndOfSpeech() { status.text = "Processing what you said…" }
                    override fun onEvent(eventType: Int, params: Bundle?) {}
                    override fun onPartialResults(partial: Bundle?) {
                        val partialText = partial?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                        if (partialText.isNotBlank()) answer.text = "YOU SAID\n$partialText"
                    }
                    override fun onError(error: Int) {
                        if (quickLookRecognizer !== rec) return
                        quickLookListening = false
                        try { rec.destroy() } catch (_: Exception) {}
                        quickLookRecognizer = null
                        mic.text = "  TAP JARVIS TO SPEAK  "
                        status.text = "I couldn't catch that (error $error). Tap Jarvis and retry."
                        wakeLoop(true)
                    }
                    override fun onResults(results: Bundle?) {
                        if (quickLookRecognizer !== rec) return
                        val command = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
                        quickLookListening = false
                        try { rec.destroy() } catch (_: Exception) {}
                        quickLookRecognizer = null
                        mic.text = "  TAP JARVIS TO SPEAK  "
                        wakeLoop(true)
                        if (command.isBlank()) {
                            status.text = "No clear command detected. Tap Jarvis to retry."
                            return
                        }
                        commandBusy = true
                        answer.text = "YOU SAID\n$command\n\nJARVIS\nThinking…"
                        status.text = "Sending one command to your Stashr Jarvis model…"
                        thread {
                            val reply = try {
                                val chunks = StringBuilder()
                                val done = Api(applicationContext).jarvisTalk(command) { line ->
                                    if (line.optString("t") == "text") chunks.append(line.optString("text"))
                                }
                                done?.optString("reply").orEmpty().ifBlank { chunks.toString().ifBlank { "No text response returned." } }
                            } catch (e: Exception) { "Couldn't reach Jarvis: ${e.message ?: "server unavailable"}" }
                            main.post {
                                commandBusy = false
                                answer.text = "YOU SAID\n$command\n\nJARVIS\n$reply"
                                status.text = "Command completed · screen response only · microphone off"
                            }
                        }
                    }
                })
                rec.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-IN")
                    putExtra("android.speech.extra.EXTRA_ADDITIONAL_LANGUAGES", arrayOf("hi-IN", "en-US"))
                    putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
                    putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, false)
                    putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2200L)
                    putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1600L)
                    putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 1800L)
                })
            } catch (e: Exception) {
                mic.text = "  TAP JARVIS TO SPEAK  "
                quickLookListening = false
                quickLookRecognizer = null
                status.text = "Couldn't start microphone: ${e.message ?: "unknown error"}"
            }
        }
        load()
    }

    /** Back from Quick Look to the voice screen (its one-command microphone is closed first). */
    private fun leaveQuickLook() {
        if (!quickLookShown) return
        val rec = quickLookRecognizer
        quickLookRecognizer = null
        quickLookListening = false
        try { rec?.cancel(); rec?.destroy() } catch (_: Exception) {}
        quickLookMic = null
        quickLookShown = false
        setContentView(rootView)
        setState(IDLE_TEXT, Reactor.IDLE)
        if (!conversation) wakeLoop(true)
    }

    // "Hey Jarvis" while this screen is open (or anywhere on the tablet) brings it here: start talking, with the question if one was said.
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        leaveQuickLook()
        // A person opened another app while the tablet is locked: the PIN pad.
        if (intent.getBooleanExtra(EXTRA_PIN, false)) { if (PinGate.locked(this)) showPin(PIN_UNLOCK); return }
        val q = intent.getStringExtra(EXTRA_ASK)
        if (intent.getBooleanExtra(EXTRA_WAKE, false)) strictListen = true
        if (!q.isNullOrBlank()) { if (!conversation) { conversation = true; handsPill.text = "END" ; VoiceListener.stop() }; ask(q) }
        else if (intent.getBooleanExtra(EXTRA_LISTEN, false)) { if (conversation) { turn++; busy = false; talkCall?.cancel(); interruptSpeech(); followUpListen = false; emptyListens = 0; listenSoon() } else startConversation() }
    }

    override fun onResume() {
        super.onResume()
        // Standby: the on-device "Hey Jarvis" detector listens while this screen is idle; it rests while talk mode has the microphone.
        if (jarvisOff()) setState(OFF_TEXT, Reactor.IDLE) else if (state.text == OFF_TEXT.uppercase()) setState(IDLE_TEXT, Reactor.IDLE)
        if (!conversation && !quickLookListening) wakeLoop(true)
    }

    override fun onPause() {
        // Leaving the screen ends the conversation: the microphone goes back to waiting for "Hey Jarvis" only.
        if (conversation) endConversation()
        turn++
        talkCall?.cancel()
        stopListening()
        val activeQuickLookRecognizer = quickLookRecognizer
        quickLookRecognizer = null
        quickLookListening = false
        try { activeQuickLookRecognizer?.cancel(); activeQuickLookRecognizer?.destroy() } catch (_: Exception) {}
        quickLookMic?.text = "  TAP JARVIS TO SPEAK  "
        JarvisVoice.stop()
        wakeLoop(true)
        super.onPause()
    }

    /** The background "Hey Jarvis" listener on or off (it and talk mode cannot both hold the microphone). */
    private fun wakeLoop(on: Boolean) {
        val prefs = com.tanush.stashr.hub.core.Prefs(this)
        if (on && prefs.wakeOn && prefs.jarvisOn) VoiceListener.start(this) else if (!on) VoiceListener.stop()
    }

    /** Listen after the wake listener has let go of the microphone. */
    private fun listenSoon() = main.postDelayed({ if (conversation && !busy && !speakingNow && !isFinishing) listen() }, 120)

    /** Jarvis is the home screen: Back ends a conversation but never leaves it. */
    @Deprecated("Back handling for API 26+")
    override fun onBackPressed() { if (pinPad != null) hidePin() else if (conversation) endConversation() else if (!com.tanush.stashr.hub.core.Prefs(this).jarvisHome) super.onBackPressed() }

    override fun onDestroy() { main.removeCallbacksAndMessages(null); talkCall?.cancel(); stopListening(); try { quickLookRecognizer?.destroy() } catch (_: Exception) {}; quickLookRecognizer = null; stopBarge(); fetcher.shutdownNow(); if (::orb.isInitialized) orb.stop(); super.onDestroy() }

    private fun toggleConversation() { if (conversation) endConversation() else { strictListen = false; startConversation() } }

    private fun jarvisOff() = !com.tanush.stashr.hub.core.Prefs(this).jarvisOn

    private fun startConversation() {
        if (jarvisOff()) { setState(OFF_TEXT, Reactor.IDLE); return }
        conversation = true
        emptyListens = 0
        errorsInRow = 0
        quickRetries = 0
        followUpListen = false
        beepWhenReady = true                 // "speak now": a short tone the moment the recognizer is really listening
        handsPill.text = "END"
        handsPill.alpha = 1f
        wakeLoop(false)
        if (!busy && !speakingNow) listenSoon()
    }

    private fun endConversation(note: String = IDLE_TEXT) {
        conversation = false
        strictListen = false
        bargeHeld = false
        handsPill.text = "START TALKING"
        handsPill.alpha = 0.8f
        stopListening()
        interruptSpeech()
        setState(note, Reactor.IDLE)
        if (!isFinishing) main.postDelayed({ if (!conversation && !isFinishing) wakeLoop(true) }, 300)
    }

    /** The orb: start talking; while Jarvis thinks or speaks, interrupt it and listen; while listening, stop. */
    private fun tapOrb() {
        when {
            paused.isNotEmpty() && !speakingNow && !busy -> resumeSpeech()
            speakingNow || busy -> { turn++; busy = false; replyDone = true; talkCall?.cancel(); interruptSpeech(); if (conversation) listen() else setState(IDLE_TEXT, Reactor.IDLE) }
            recognizer != null -> endConversation()
            else -> { strictListen = false; startConversation() }
        }
    }

    /** Jarvis stops talking. `keepBarge`: the microphone that heard someone talk over it keeps listening to the end of the sentence. */
    private fun interruptSpeech(keepBarge: Boolean = false) {
        // Cut off: the rest of the answer is still shown, so nothing is lost on screen.
        liveText?.let { tv -> if (liveFull.isNotEmpty() && tv.text.length < liveFull.length) tv.text = liveFull.toString().trim() }
        speakQueue.forEach { it.second.cancel(true) }
        speakQueue.clear()
        speakingNow = false
        if (!keepBarge) { spokenNow = ""; stopBarge() }
        JarvisVoice.stop()
    }

    /** One finished sentence of the answer: its audio is fetched right away; it is spoken now, or after the one being spoken. */
    private fun enqueue(sentence: String) {
        val priv = turnPrivate
        val app = applicationContext
        val tv = liveText
        val show = { if (tv != null) reveal(tv, sentence) }
        // Nothing is playing: this sentence is streamed (it starts while the server is still making it). Later sentences are
        // fetched in the background, so each is ready the moment the one before ends.
        if (!speakingNow && speakQueue.isEmpty()) { speakStreamed(sentence, priv, show); return }
        speakQueue.add(Spoken(sentence, fetcher.submit<ByteArray?> { JarvisVoice.fetch(app, sentence, priv) }, show))
        if (!speakingNow) speakNext()
    }

    /** Adds a spoken sentence to its panel (once). */
    private fun reveal(tv: TextView, sentence: String) {
        val now = tv.text.toString()
        val s = sentence.trim()
        if (s.isEmpty() || now.contains(s)) return
        tv.text = if (now.isEmpty()) s else "$now $s"
        scroll.post { scroll.fullScroll(View.FOCUS_DOWN) }
    }

    private fun speakStreamed(sentence: String, priv: Boolean, show: () -> Unit = {}) {
        speakingNow = true
        currentSentence = sentence
        spokenNow = (spokenNow + " " + sentence).takeLast(600)
        setState("Speaking… talk to interrupt", Reactor.SPEAKING)
        if (conversation && bargeRecognizer == null) bargeListen()
        val myTurn = turn
        JarvisVoice.playStream(this, sentence, priv, onStart = show) { if (myTurn == turn && !isFinishing) speakNext() }
    }

    private fun speakNext() {
        val item = speakQueue.poll()
        if (item == null) { speakingNow = false; spokenNow = ""; currentSentence = ""; stopBarge(); if (replyDone) afterAnswer(); return }
        speakingNow = true
        currentSentence = item.first
        spokenNow = (spokenNow + " " + item.first).takeLast(600)
        setState("Speaking… talk to interrupt", Reactor.SPEAKING)
        if (conversation && bargeRecognizer == null) bargeListen()
        val myTurn = turn
        thread {
            val audio = try { item.second.get(25, java.util.concurrent.TimeUnit.SECONDS) } catch (e: Exception) { null }
            main.post {
                if (myTurn != turn || isFinishing) return@post
                JarvisVoice.play(this, item.first, audio, onStart = item.show) { if (myTurn == turn && !isFinishing) speakNext() }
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
                if (bargeRecognizer !== rec || bargeHeld) return
                val heard = partial?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                // Someone starts talking over Jarvis ("ruko", "wait, no…", "Jarvis, …"): it goes quiet at once and keeps listening;
                // the whole sentence decides. Anything else (the TV, the room, its own voice) is ignored.
                val ctl = TalkWords.control(heard)
                if (ctl == "pause" || ctl == "stop" || ((TalkWords.startsBarge(heard) || VoiceListener.afterWake(heard) != null) && isOwner(heard))) {
                    holdForBarge(); setState("\u201C$heard\u201D", Reactor.LISTENING)
                }
            }
            override fun onError(error: Int) {
                if (bargeRecognizer !== rec) return
                stopBarge()
                // Went quiet for a sentence that never came (no match): carry on where it stopped.
                if (bargeHeld) { bargeHeld = false; resumeSpeech(); return }
                if (speakingNow && conversation) main.postDelayed({ if (speakingNow && conversation && bargeRecognizer == null) bargeListen() }, 200)
            }
            override fun onResults(results: Bundle?) {
                if (bargeRecognizer !== rec) return
                stopBarge()
                val heard = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                val held = bargeHeld
                bargeHeld = false
                val ctl = TalkWords.control(heard)
                val b = TalkWords.barge(heard)
                val after = VoiceListener.afterWake(heard)
                val wakeCmd = after?.takeIf { it.isNotEmpty() }
                when {
                    ctl == "stop" -> stopSpeechAndListen()
                    ctl == "pause" -> if (held) pausedToListen() else pauseSpeech()
                    // Not the owner (the TV, the room, Jarvis's own voice coming back): carry on.
                    !isOwner(heard) -> if (held) resumeSpeech() else if (speakingNow && conversation) bargeListen()
                    wakeCmd != null && isEnd(wakeCmd) -> sayBye()
                    b.kind == "ask" -> ask(b.rest)                            // "wait, no, tell me the second point"
                    wakeCmd != null -> ask(wakeCmd)                           // "Jervis, what about tomorrow"
                    after != null -> stopSpeechAndListen()                    // "Jarvis" alone
                    b.kind == "stop" -> stopSpeechAndListen()
                    b.kind == "pause" -> if (held) pausedToListen() else pauseSpeech()
                    held -> resumeSpeech()
                    speakingNow && conversation -> bargeListen()
                }
            }
        })
        rec.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, if (offlineOk) "en-US" else "en-IN")
            putExtra("android.speech.extra.EXTRA_ADDITIONAL_LANGUAGES", if (offlineOk) arrayOf("en-GB") else arrayOf("hi-IN", "en-US"))
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, offlineOk)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, packageName)
        })
    }

    /** "Ruko / pause / wait": Jarvis stops mid-answer and keeps what was left; "continue" (or a tap on the core) says it. */
    private fun pauseSpeech() {
        val left = ArrayList<String>()
        if (currentSentence.isNotEmpty()) left.add(currentSentence)
        left.addAll(speakQueue.map { it.first })
        pausedTurn = turn
        turn++
        busy = false; replyDone = true
        interruptSpeech()
        paused.clear(); paused.addAll(left)
        setState("Paused · say \u201Ccontinue\u201D", Reactor.IDLE)
        followUpListen = false; emptyListens = 0
        if (conversation) main.postDelayed({ if (conversation && !busy && !speakingNow && !isFinishing) listen() }, 300)
    }

    /**
     * Someone started talking over Jarvis: it goes quiet now, keeps what was left to say (like "ruko"), and the barge microphone
     * listens to the end of the sentence, which then asks, pauses, stops, or (not for Jarvis after all) carries on.
     */
    private fun holdForBarge() {
        if (bargeHeld || !speakingNow) return
        bargeHeld = true
        val left = ArrayList<String>()
        if (currentSentence.isNotEmpty()) left.add(currentSentence)
        left.addAll(speakQueue.map { it.first })
        pausedTurn = turn
        turn++
        busy = false; replyDone = true
        interruptSpeech(keepBarge = true)
        paused.clear(); paused.addAll(left)
    }

    /** Held, and it was "wait" / "ruko": stay paused and listen for "continue" or a new question. */
    private fun pausedToListen() {
        setState("Paused · say \u201Ccontinue\u201D", Reactor.IDLE)
        followUpListen = false; emptyListens = 0
        if (conversation) main.postDelayed({ if (conversation && !busy && !speakingNow && !isFinishing) listen() }, 300)
    }

    /**
     * "Continue" (or a talk-over that was not for Jarvis): the same answer carries on from the sentence it stopped in, and the
     * sentences still on their way from the server follow (they used to be lost when the pause came before the answer was complete).
     */
    private fun resumeSpeech() {
        val left = paused.toList()
        val t = pausedTurn
        paused.clear(); pausedTurn = -1
        val streaming = t >= 0 && talkTurn == t && talkCall?.finished == false
        if (left.isEmpty() && !streaming) { if (conversation) afterAnswer() else setState(IDLE_TEXT, Reactor.IDLE); return }
        if (t >= 0) turn = t else turn++
        busy = streaming; replyDone = !streaming
        if (left.isEmpty()) { setState("Thinking…", Reactor.THINKING); return }
        left.forEach { enqueue(it) }
    }

    /** "Stop / bas" while Jarvis talks: it stops and listens for what comes next (once). */
    private fun stopSpeechAndListen() {
        paused.clear(); pausedTurn = -1
        bargeHeld = false
        talkCall?.cancel()
        turn++; busy = false; replyDone = true
        interruptSpeech()
        if (conversation) { followUpListen = true; emptyListens = 0; listenSoon() } else setState(IDLE_TEXT, Reactor.IDLE)
    }

    /** "Show my laptop screen": the Mac's picture, full screen over the HUD; a tap (or a minute) closes it. */
    private fun showMacScreen() {
        val app = applicationContext
        thread {
            val bytes = try { Api(app).macScreen() } catch (e: Exception) { null }
            val bmp = bytes?.let { try { android.graphics.BitmapFactory.decodeByteArray(it, 0, it.size) } catch (e: Exception) { null } }
            main.post {
                if (isFinishing || bmp == null) return@post
                val view = android.widget.ImageView(this).apply {
                    setImageBitmap(bmp); scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
                    setBackgroundColor(Color.argb(235, 0, 0, 0)); isClickable = true
                    contentDescription = "Your Mac's screen"
                }
                view.setOnClickListener { rootView.removeView(view) }
                rootView.addView(view, FrameLayout.LayoutParams(-1, -1))
                main.postDelayed({ if (view.parent != null) rootView.removeView(view) }, 60_000)
            }
        }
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
    /** "ok bye", "end", "stop listening", "that's all", "bas": ends talk mode and closes the microphone. Pure. */
    private fun isEnd(cmd: String) = Regex("""^\s*(?:ok(?:ay)?\s+|alright\s+)?(bas|bas karo|stop|stop listening|bye|bye bye|bye jarvis|good ?bye|end|end it|end chat|end the chat|exit|that'?s all|that'?s it|thank you|thank you jarvis|thanks|thanks jarvis|nothing|never ?mind|no thanks|ruk jao|band karo|chup|chup raho)(?:\s+jarvis)?\s*[.!]?\s*$""", RegexOption.IGNORE_CASE).matches(cmd.trim())

    /** "good night", "shubh ratri": say good night, end talk mode, dim and switch the screen off. Pure. */
    private fun isGoodNight(cmd: String) = Regex("""\b(good ?night|shubh ratri|so ja(?:o)?|sleep mode|night mode)\b""", RegexOption.IGNORE_CASE).containsMatchIn(cmd)

    private fun goodNight() {
        turn++; busy = false; talkCall?.cancel(); interruptSpeech(); stopListening()
        conversation = false; handsPill.text = "START TALKING"
        bubble("Good night. Turning the screen off.", mine = false)
        setState("Good night", Reactor.IDLE)
        JarvisVoice.playStream(this, "Good night. Sleep well.", false) {
            window.attributes = window.attributes.apply { screenBrightness = 0.01f }
            main.postDelayed({
                try { com.tanush.stashr.hub.core.ScreenGuard.lockNow() } catch (e: Exception) { }
                window.attributes = window.attributes.apply { screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE }
                wakeLoop(true)
            }, 600)
        }
    }

    /** Ends talk mode with a short spoken goodbye; the microphone closes (only the on-device "Hey Jarvis" detector keeps listening). */
    private fun sayBye() {
        endConversation("Okay. Say \u201CHey Jarvis\u201D when you need me.")
        JarvisVoice.playStream(this, "Okay, goodbye.", false) {}
    }

    private fun afterAnswer() {
        if (isFinishing) return
        followUpListen = true
        emptyListens = 0
        if (conversation) main.postDelayed({ if (conversation && !busy && !speakingNow && !isFinishing) listen() }, 250)
        else setState(IDLE_TEXT, Reactor.IDLE)
    }

    private fun setState(s: String, mode: Int) { state.text = s.uppercase(); orb.mode = mode; if (mode != Reactor.IDLE) poke() }

    /** Something happened: the screen stays bright for another minute and a half. */
    private fun poke() { lastTouch = System.currentTimeMillis(); if (::idleShade.isInitialized && idleShade.visibility == View.VISIBLE) idleShade.visibility = View.GONE }
    private fun wakeUp() { poke() }

    override fun dispatchTouchEvent(ev: android.view.MotionEvent?): Boolean {
        poke()
        // Locked: a person's touch opens the PIN pad and reaches nothing else. Voice, alerts and automations carry on.
        if (ev != null && pinPad == null && PinGate.locked(this)) {
            if (ev.actionMasked == android.view.MotionEvent.ACTION_UP) showPin(PIN_UNLOCK)
            return true
        }
        PinGate.touch(this)
        return super.dispatchTouchEvent(ev)
    }

    private fun beep() { try { android.media.ToneGenerator(android.media.AudioManager.STREAM_MUSIC, 60).startTone(android.media.ToneGenerator.TONE_PROP_ACK, 120) } catch (_: Exception) {} }

    /* ───────── the tablet PIN ───────── */

    private fun refreshLockLabel() {
        if (!::lockBtn.isInitialized) return
        // A PIN pad left open after the tablet stopped needing one (the phone came home in AUTO): it goes away by itself.
        if (pinPad != null && pinMode == PIN_UNLOCK && !PinGate.locked(this)) hidePin()
        val (t, c) = when {
            !PinGate.hasPin(this) -> "SET PIN" to Hud.DIM
            PinGate.locked(this) -> "LOCKED" to Hud.AMBER
            PinGate.mode(this) == PinGate.MODE_OFF -> "PIN OFF" to Hud.DIM
            PinGate.mode(this) == PinGate.MODE_AUTO -> (if (PinGate.ownerAway(this)) "AUTO · LOCK" else "AUTO · OPEN") to Hud.TEAL
            else -> "LOCK" to Hud.TEAL
        }
        if (lockBtn.text != t) { lockBtn.text = t; lockBtn.setTextColor(c); lockBtn.background = Hud.panel(this, c) }
    }

    private fun lockPressed() {
        if (!PinGate.hasPin(this)) { showPin(PIN_NEW); return }
        if (PinGate.locked(this)) { showPin(PIN_UNLOCK); return }
        pinOptions()
    }

    /** The PIN switch (only while open): off, on, auto with the phone it follows, lock now, change or remove. */
    private fun pinOptions() {
        if (!PinGate.hasPin(this) || PinGate.locked(this)) return
        val mode = PinGate.mode(this)
        val phone = PinGate.autoPhone(this)
        val mark = { m: String -> if (mode == m) "●  " else "○  " }
        val items = arrayListOf(
            mark(PinGate.MODE_OFF) + "PIN off (never asks)",
            mark(PinGate.MODE_ON) + "PIN on (always)",
            mark(PinGate.MODE_AUTO) + "Auto: locked while “$phone” is away from home (now: ${PinGate.ownerState(this)})",
            "Auto follows which phone…", "Lock now", "Change PIN", "Remove PIN")
        android.app.AlertDialog.Builder(this).setTitle("Tablet PIN")
            .setItems(items.toTypedArray()) { _, which ->
                when (which) {
                    0 -> { PinGate.setMode(this, PinGate.MODE_OFF); bubble("PIN is off. Nobody is asked for it until you switch it on.", mine = false) }
                    1 -> { PinGate.setMode(this, PinGate.MODE_ON); bubble("PIN is on. The tablet locks after 2 minutes without a touch.", mine = false) }
                    2 -> { PinGate.setMode(this, PinGate.MODE_AUTO); bubble("Auto lock is on: locked while $phone is away, open while it is home.", mine = false) }
                    3 -> {
                        val input = android.widget.EditText(this).apply { setText(phone); setSingleLine(true) }
                        android.app.AlertDialog.Builder(this).setTitle("Part of the phone's name (e.g. A38)").setView(input)
                            .setPositiveButton("Save") { _, _ -> val v = input.text.toString().trim(); if (v.isNotEmpty()) { PinGate.setAutoPhone(this, v); com.tanush.stashr.hub.core.HubService.reportNow(this) } }
                            .setNegativeButton("Cancel", null).show()
                    }
                    4 -> { if (PinGate.mode(this) == PinGate.MODE_OFF) PinGate.setMode(this, PinGate.MODE_ON); PinGate.lock(); setState("Locked · touch to enter the PIN", Reactor.IDLE) }
                    5 -> showPin(PIN_NEW)
                    6 -> { PinGate.clear(this); bubble("The tablet PIN is removed.", mine = false) }
                }
                refreshLockLabel()
            }.setNegativeButton("Cancel", null).show()
    }

    private fun showPin(mode: Int) {
        hidePin()
        pinMode = mode; pinEntry.setLength(0)
        val d = resources.displayMetrics.density
        val pad = FrameLayout(this).apply { setBackgroundColor(Color.argb(232, 1, 6, 12)); isClickable = true }
        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER_HORIZONTAL }
        col.addView(Hud.label(this, when (mode) { PIN_NEW -> "SET A TABLET PIN"; PIN_AGAIN -> "ENTER IT AGAIN"; else -> "LOCKED  //  ENTER PIN" }, 22f, Hud.CYAN, 0.24f).apply { gravity = Gravity.CENTER })
        col.addView(Hud.label(this, if (mode == PIN_UNLOCK) "Jarvis, WhatsApp sending and job applying keep running" else "4 to 8 digits. People need it; automations never do.", 12f, Hud.DIM, 0.08f).apply { gravity = Gravity.CENTER; setPadding(0, (8 * d).toInt(), 0, (18 * d).toInt()) })
        pinDots = Hud.label(this, "", 30f, Hud.TEXT, 0.5f).apply { gravity = Gravity.CENTER }
        col.addView(pinDots)
        pinMsg = Hud.label(this, "", 13f, Hud.AMBER, 0.08f).apply { gravity = Gravity.CENTER; setPadding(0, (8 * d).toInt(), 0, (14 * d).toInt()) }
        col.addView(pinMsg)
        val keys = listOf("1", "2", "3", "4", "5", "6", "7", "8", "9", "CLEAR", "0", "⌫")
        for (r in 0 until 4) {
            val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER }
            for (c in 0 until 3) {
                val k = keys[r * 3 + c]
                val b = Hud.button(this, k, if (k.length == 1 && k[0].isDigit()) Hud.CYAN else Hud.DIM) { pinKey(k) }.apply { textSize = if (k.length == 1) 26f else 13f }
                row.addView(b, LinearLayout.LayoutParams((92 * d).toInt(), (72 * d).toInt()).apply { setMargins((7 * d).toInt(), (7 * d).toInt(), (7 * d).toInt(), (7 * d).toInt()) })
            }
            col.addView(row)
        }
        val bottom = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER; setPadding(0, (14 * d).toInt(), 0, 0) }
        bottom.addView(Hud.button(this, "Cancel", Hud.DIM) { hidePin() }, LinearLayout.LayoutParams(-2, -2).apply { rightMargin = (14 * d).toInt() })
        bottom.addView(Hud.button(this, "OK", Hud.TEAL) { pinSubmit() })
        col.addView(bottom)
        pad.addView(col, FrameLayout.LayoutParams(-2, -2, Gravity.CENTER))
        rootView.addView(pad, FrameLayout.LayoutParams(-1, -1))
        pinPad = pad
        pinDraw()
    }

    private fun hidePin() { pinPad?.let { rootView.removeView(it) }; pinPad = null; pinEntry.setLength(0) }

    private fun pinDraw(msg: String = "") {
        val shown = maxOf(4, pinEntry.length)
        pinDots.text = (0 until shown).joinToString(" ") { if (it < pinEntry.length) "●" else "○" }
        pinMsg.text = msg
    }

    private fun pinKey(k: String) {
        when (k) {
            "CLEAR" -> pinEntry.setLength(0)
            "⌫" -> if (pinEntry.isNotEmpty()) pinEntry.setLength(pinEntry.length - 1)
            else -> if (pinEntry.length < 8) pinEntry.append(k)
        }
        pinDraw()
        // Unlocking needs no OK once the PIN's own length is typed.
        if (pinMode == PIN_UNLOCK && pinEntry.length == PinGate.length(this)) pinSubmit()
    }

    private fun pinSubmit() {
        val e = pinEntry.toString()
        when (pinMode) {
            PIN_UNLOCK -> {
                val wait = PinGate.waitSeconds()
                if (wait > 0) { pinEntry.setLength(0); pinDraw("Too many tries. Wait $wait s."); return }
                if (PinGate.check(this, e)) { hidePin(); refreshLockLabel(); setState(IDLE_TEXT, Reactor.IDLE) }
                else { pinEntry.setLength(0); pinDraw(if (PinGate.waitSeconds() > 0) "Too many tries. Wait ${PinGate.waitSeconds()} s." else "Wrong PIN") }
            }
            PIN_NEW -> if (!PinGate.validPin(e)) pinDraw("Use 4 to 8 digits") else { pinFirst = e; pinMode = PIN_AGAIN; pinEntry.setLength(0); showPinAgain() }
            PIN_AGAIN -> if (e != pinFirst) { pinFirst = ""; showPin(PIN_NEW); pinDraw("They didn't match. Start again.") } else {
                PinGate.set(this, e); pinFirst = ""; hidePin(); refreshLockLabel()
                bubble("PIN set and on. Tap the lock button to switch it off, or to Auto (locked only while ${PinGate.autoPhone(this)} is away from home). Jarvis, WhatsApp sending and job applying keep working while it is locked.", mine = false)
            }
        }
    }

    private fun showPinAgain() { val first = pinFirst; showPin(PIN_AGAIN); pinFirst = first }

    /* ───────── live tiles ───────── */

    private fun refreshHud() {
        val app = applicationContext
        thread {
            val h = try { Api(app).get("/home/agent/jarvis/hud") } catch (e: Exception) { null } ?: return@thread
            main.post { if (!isFinishing) drawTiles(h) }
        }
    }

    private fun tile(title: String, value: String, accent: Int, lines: List<String>): View = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        background = Hud.panel(this@JarvisActivity, accent)
        setPadding(ui.dp(14), ui.dp(10), ui.dp(14), ui.dp(12))
        addView(Hud.label(this@JarvisActivity, title, 10f, accent, 0.25f))
        if (value.isNotEmpty()) addView(Hud.label(this@JarvisActivity, value, 24f, Hud.TEXT, 0.04f).apply { setPadding(0, ui.dp(4), 0, ui.dp(2)); setTypeface(Hud.MONO, android.graphics.Typeface.BOLD) })
        lines.filter { it.isNotBlank() }.forEach { addView(ui.text(it, 13f, Hud.DIM).apply { setPadding(0, ui.dp(2), 0, 0) }) }
    }

    private fun drawTiles(h: JSONObject) {
        tiles.removeAllViews()
        val rupees = { n: Long -> java.text.NumberFormat.getIntegerInstance(java.util.Locale("en", "IN")).format(n) }
        h.optJSONObject("servers")?.let { s ->
            val up = s.optInt("up"); val total = s.optInt("total"); val down = s.optJSONArray("down")
            val o = s.optJSONObject("oracle")
            val bad = up < total
            hudStatus = if (bad) "${total - up} SYSTEM${if (total - up > 1) "S" else ""} DOWN" else "ALL SYSTEMS NOMINAL"
            tiles.addView(tile("SYSTEMS", "$up / $total UP", if (bad) Hud.AMBER else Hud.TEAL, listOfNotNull(
                o?.let { "Oracle  CPU ${it.optInt("cpu")}%  ·  MEM ${it.optInt("mem")}%" },
                if (down != null && down.length() > 0) "Down: " + (0 until down.length()).joinToString(", ") { down.optString(it) } else "Every server answered")))
        } ?: tiles.addView(tile("SYSTEMS", "CHECKING…", Hud.DIM, listOf("First check runs in the background")))
        h.optJSONArray("phones")?.let { arr ->
            val lines = (0 until arr.length()).map { i -> arr.getJSONObject(i) }.map { p ->
                val where = when (p.optString("state")) { "home" -> "home"; "coming" -> "coming home"; else -> p.optString("place").ifEmpty { if (p.isNull("km")) "away" else "${p.optDouble("km")} km away" } }
                val bat = if (p.isNull("battery")) "" else "  ·  ${p.optInt("battery")}%${if (p.optBoolean("charging")) "⚡" else ""}"
                "${p.optString("person")}: $where$bat"
            }
            if (lines.isNotEmpty()) tiles.addView(tile("FAMILY", "", Hud.CYAN, lines))
        }
        h.optJSONObject("money")?.let { m ->
            tiles.addView(tile("MONEY · THIS MONTH", "₹" + rupees(m.optLong("out")), Hud.CYAN, listOf("Out ₹${rupees(m.optLong("out"))}  ·  In ₹${rupees(m.optLong("in"))}")))
        }
        h.optString("bills").takeIf { it.isNotBlank() }?.let { b -> tiles.addView(tile("BILLS", "", if (b.startsWith("No bills")) Hud.DIM else Hud.AMBER, listOf(b))) }
        h.optJSONObject("reminder")?.let { r ->
            val at = java.text.SimpleDateFormat("EEE h:mm a", java.util.Locale.ENGLISH).format(java.util.Date(java.time.Instant.parse(r.optString("at")).toEpochMilli()))
            tiles.addView(tile("NEXT REMINDER", "", Hud.CYAN, listOf("$at  →  ${r.optString("to")}", r.optString("text"))))
        }
    }

    private fun greeting(): String { val h = java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY); return if (h < 12) "morning" else if (h < 17) "afternoon" else "evening" }

    /** One line of the conversation: a HUD panel with who said it. Returns the text view (Jarvis's fills in while it streams). */
    private fun panelLine(text: String, mine: Boolean, note: String? = null): TextView {
        val accent = if (mine) Hud.TEAL else Hud.CYAN
        val tv = ui.text(text, 19f, Hud.TEXT)
        val b = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = Hud.panel(this@JarvisActivity, accent, strong = mine)
            setPadding(ui.dp(16), ui.dp(10), ui.dp(16), ui.dp(12))
            addView(Hud.label(this@JarvisActivity, if (mine) "YOU  >" else "JARVIS  >", 10f, accent, 0.25f).apply { setPadding(0, 0, 0, ui.dp(5)) })
            addView(tv)
            if (note != null) addView(Hud.label(this@JarvisActivity, note, 10f, Hud.DIM, 0.05f))
        }
        b.layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { gravity = if (mine) Gravity.END else Gravity.START }
        log.addView(b)
        while (log.childCount > 40) log.removeViewAt(0)
        scroll.post { scroll.fullScroll(View.FOCUS_DOWN) }
        return tv
    }

    private fun bubble(text: String, mine: Boolean, note: String? = null) { panelLine(text, mine, note) }

    private fun ask(raw: String, alts: List<String> = emptyList()) {
        val t = raw.trim()
        if (t.isEmpty()) return
        paused.clear(); pausedTurn = -1
        bargeHeld = false
        turn++
        val myTurn = turn
        // A new question: the answer still coming for the last one is closed, so the server stops it (and runs nothing more for it).
        talkCall?.cancel()
        val call = Api.TalkCall()
        talkCall = call
        talkTurn = myTurn
        busy = true
        turnPrivate = false
        replyDone = false
        stopListening()
        interruptSpeech()
        if (isEnd(t)) { if (conversation) sayBye() else endConversation(); return }
        if (isGoodNight(t)) { bubble(t, mine = true); goodNight(); return }
        // "Open Mukta's chat", "send hello to Papa", "play bhakti songs": done on the tablet by the floating Jarvis (it stays with
        // the app that opens, and asks before sending a message).
        val quick = com.tanush.stashr.hub.core.ScreenAgent.parse(t, packageName)
        if ((quick is com.tanush.stashr.hub.core.ScreenAgent.Quick.WaChat || quick is com.tanush.stashr.hub.core.ScreenAgent.Quick.WaSend || quick is com.tanush.stashr.hub.core.ScreenAgent.Quick.Play)
            && com.tanush.stashr.hub.whatsapp.WhatsAppAccessibility.instance != null) {
            bubble(t, mine = true)
            busy = false; replyDone = true
            if (conversation) endConversation("On it.")
            JarvisBubble.handle(applicationContext, t)
            return
        }
        confirmRow.visibility = View.GONE
        bubble(t, mine = true)
        val live = liveBubble()
        liveText = live
        liveFull = StringBuilder()
        quickRetries = 0
        setState("Thinking…", Reactor.THINKING)
        // Sentences of a paused answer that arrive later are kept for "continue".
        val split = com.tanush.stashr.hub.voice.Sentences { s -> main.post { if (myTurn == turn) enqueue(s) else if (myTurn == pausedTurn) paused.add(s) } }
        thread {
            var streamed = false
            val done = try {
                Api(this).jarvisTalk(t, alts, call) { line ->
                    if (line.optString("t") == "text") {
                        val piece = line.optString("text")
                        streamed = true
                        main.post { if (myTurn == turn) liveFull.append(piece) }
                        split.push(piece)
                    }
                }
            } catch (e: Api.TalkCancelled) {
                return@thread                                   // cut off on purpose: nothing to say or show
            } catch (e: com.tanush.stashr.hub.core.ApiError) {
                JSONObject().put("reply", if (e.status in 502..504) "Stashr's server is restarting. Ask me again in a minute." else e.message ?: "Could not reach Stashr.")
            } catch (e: java.io.IOException) { JSONObject().put("reply", "I can't reach Stashr right now. Check the Wi-Fi, or ask again in a minute.") }
            catch (e: Exception) { JSONObject().put("reply", e.message ?: "Could not reach Stashr.") }
            val reply = done?.optString("reply").orEmpty().ifEmpty { "Done." }
            if (done?.optBoolean("private") == true) main.post { if (myTurn == turn) turnPrivate = true }
            if (!streamed) split.push(reply)
            split.flush()
            main.post {
                if (isFinishing) return@post
                // What the answer does on this tablet happens even when the talking was paused: the music, the Mac's screen.
                if (myTurn == turn || myTurn == pausedTurn) {
                    done?.optJSONObject("local")?.let { l ->
                        try { com.tanush.stashr.hub.core.TabletActions.run(this, l.optString("type"), l.optJSONObject("args")?.optString("action").orEmpty()) } catch (e: Exception) { bubble(e.message ?: "That didn't work on the tablet.", mine = false) }
                    }
                    if (done?.optJSONObject("show")?.optString("kind") == "mac_screen") showMacScreen()
                }
                if (myTurn != turn) return@post
                busy = false
                replyDone = true
                if (!streamed) liveFull = StringBuilder(reply)
                // Nothing could be spoken (no sentence came out of the splitter): show the answer as text.
                if (live.text.isEmpty() && !speakingNow && speakQueue.isEmpty()) live.text = liveFull.toString().ifBlank { reply }
                // Switched off on the website: the answer says so; remember it at once and stop listening.
                if (done?.optBoolean("off") == true) { com.tanush.stashr.hub.core.Prefs(this).jarvisOn = false; if (conversation) endConversation(OFF_TEXT) }
                if (done?.optString("open") == "today") startActivity(Intent(this, TodayActivity::class.java))
                confirmRow.visibility = if (done?.has("confirm") == true) View.VISIBLE else View.GONE
                refreshHud()
                if (!speakingNow && speakQueue.isEmpty()) afterAnswer()
            }
        }
    }

    /** Jarvis's panel that fills in while the answer is written. */
    private fun liveBubble(): TextView = panelLine("", mine = false)

    private fun listen() {
        if (jarvisOff()) { if (conversation) endConversation(OFF_TEXT) else setState(OFF_TEXT, Reactor.IDLE); return }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) { requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 7); return }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) { setState("Speech recognition is not available. Install the Google app.", Reactor.IDLE); return }
        JarvisVoice.stop()
        stopListening()
        val rec = SpeechRecognizer.createSpeechRecognizer(this)
        recognizer = rec
        setState("Listening…", Reactor.LISTENING)
        listenStart = android.os.SystemClock.elapsedRealtime()
        heardSpeech = false
        rec.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) { if (beepWhenReady) { beepWhenReady = false; beep() } }
            override fun onBeginningOfSpeech() { heardSpeech = true }
            override fun onRmsChanged(rmsdB: Float) { orb.level = ((rmsdB + 2f) / 12f).coerceIn(0f, 1f) }
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() { setState("Thinking…", Reactor.THINKING) }
            override fun onEvent(eventType: Int, params: Bundle?) {}
            override fun onPartialResults(partial: Bundle?) {
                partial?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.let { if (it.isNotBlank()) state.text = "“$it”" }
            }
            override fun onError(error: Int) {
                stopListening()
                val again = { main.postDelayed({ if (conversation && !busy && !speakingNow && !isFinishing) listen() }, 150) }
                if (offlineOk && (error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE || error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED || error == SpeechRecognizer.ERROR_SERVER)) {
                    noOfflinePack = true; offlineUntil = 0L             // the offline pack is missing here: online from now on, at once
                    if (conversation) { again(); return }
                }
                if (!offlineOk && !noOfflinePack && TalkWords.isNetworkError(error)) {
                    offlineUntil = System.currentTimeMillis() + 3 * 60_000L   // no network: the offline pack for a few minutes
                    if (conversation) { again(); return }
                }
                val silent = error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
                // Google's recognizer sometimes answers "no match" within a second, before anyone could speak: that is not
                // silence, listen again at once (it used to close the microphone, so Jarvis "didn't hear" the first time).
                val early = android.os.SystemClock.elapsedRealtime() - listenStart < 1500 && !heardSpeech
                if (conversation && (silent || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY || error == SpeechRecognizer.ERROR_CLIENT) && early && quickRetries < 4) {
                    quickRetries++
                    main.postDelayed({ if (conversation && !busy && !speakingNow && !isFinishing) listen() }, if (silent) 60L else 300L); return
                }
                if (conversation) {
                    // Follow-up mode, like Alexa: after an answer the microphone stays open for ONE follow-up, then closes by itself.
                    if (silent) {
                        emptyListens++
                        // Right after "Hey Jarvis" two quiet listens are allowed (people take a breath); after an answer, one.
                        if (emptyListens >= (if (followUpListen) FOLLOW_UP_TRIES else WAKE_TRIES)) { endConversation("Say \u201CHey Jarvis\u201D when you need me."); return }
                        again(); return
                    }
                    // Other errors retry a little, never forever (a stuck recogniser used to keep the microphone open).
                    if (++errorsInRow >= 4) { endConversation("I can't hear right now. Tap the core to try again."); return }
                    main.postDelayed({ if (conversation && !busy && !speakingNow && !isFinishing) listen() }, 800L); return
                }
                setState(IDLE_TEXT, Reactor.IDLE)
            }
            override fun onResults(results: Bundle?) {
                stopListening()
                errorsInRow = 0
                val heard = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
                val scores = results?.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES)
                val said = TalkWords.accept(heard, scores, followUpListen || strictListen).orEmpty()
                val cmd = VoiceListener.afterWake(said)?.ifEmpty { null } ?: said
                if (cmd.isBlank()) {
                    // Background talk (low confidence) after an answer counts as silence: the microphone closes.
                    if (conversation) { if (++emptyListens >= FOLLOW_UP_TRIES) endConversation("Say \u201CHey Jarvis\u201D when you need me.") else listen() }
                    else setState(IDLE_TEXT, Reactor.IDLE)
                    return
                }
                if (paused.isNotEmpty()) when (TalkWords.control(cmd)) {
                    "resume" -> { resumeSpeech(); return }
                    "stop" -> { paused.clear(); pausedTurn = -1; endConversation("Okay."); return }
                }
                emptyListens = 0
                strictListen = false
                ask(cmd, TalkWords.alternatives(heard).map { VoiceListener.afterWake(it)?.ifEmpty { null } ?: it })
            }
        })
        rec.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, if (offlineOk) "en-US" else "en-IN")
            putExtra("android.speech.extra.EXTRA_ADDITIONAL_LANGUAGES", if (offlineOk) arrayOf("en-GB") else arrayOf("hi-IN", "en-US"))
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, packageName)
            // The question ends after ~0.7 s of silence. On-device recognition only once it is known to work here: without the
            // offline English pack Google's recognizer answers LANGUAGE_PACK_ERROR (13) and nothing is ever heard.
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, offlineOk)
            // 0.9 s of silence ends the question: 0.7 s cut people off when they paused mid-sentence ("papa ... kahan hain").
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 900L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 900L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 1500L)
        })
    }

    private fun stopListening() {
        recognizer?.let { try { it.cancel(); it.destroy() } catch (_: Exception) {} }
        recognizer = null
        orb.level = 0f
    }

    companion object {
        const val EXTRA_ASK = "ask"
        const val EXTRA_LISTEN = "listen"
        /** Opened by the "Hey Jarvis" detector (not a tap): the command after it is held to the stricter rule. */
        const val EXTRA_WAKE = "wake"
        const val FOLLOW_UP_TRIES = 1                 // one quiet (or background-noise) listen after an answer: the microphone closes
        const val WAKE_TRIES = 2                      // right after "Hey Jarvis" or a tap: two quiet listens before it closes
        const val EXTRA_PIN = "pin"
        private const val PIN_UNLOCK = 0
        private const val PIN_NEW = 1
        private const val PIN_AGAIN = 2
        const val IDLE_TEXT = "Say \u201CHey Jarvis\u201D or tap the core"
        const val OFF_TEXT = "Jarvis is off (turn it on from the Stashr website)"
        /** True while LinkedIn, Naukri or WhatsApp is driving the screen: the Jarvis screen must not cover it. */
        fun screenTaken(): Boolean = com.tanush.stashr.hub.core.TabletLock.linkedInActive || com.tanush.stashr.hub.core.TabletLock.whatsappWants() ||
            com.tanush.stashr.hub.whatsapp.WaLeadSender.isBusy() || com.tanush.stashr.hub.whatsapp.WhatsAppSender.job?.done == false

        /**
         * Opens the Jarvis screen. Not while a job applies or a WhatsApp message goes out: "Hey Jarvis" (said, or heard from the TV)
         * used to open it on top of the LinkedIn form or WhatsApp mid-way, so the run lost its screen and failed or timed out.
         * Returns false when it was not opened.
         */
        fun open(ctx: Context, listen: Boolean = false, ask: String? = null, byVoice: Boolean = false): Boolean {
            if (screenTaken()) { android.util.Log.i("StashrJarvis", "not opening Jarvis: the tablet is applying or sending WhatsApp"); return false }
            ctx.startActivity(Intent(ctx, JarvisActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(EXTRA_LISTEN, listen).putExtra(EXTRA_WAKE, byVoice).apply { if (ask != null) putExtra(EXTRA_ASK, ask) })
            return true
        }
    }
}
