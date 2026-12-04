package com.tanush.stashr.hub.core

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.graphics.Rect
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.view.accessibility.AccessibilityNodeInfo
import com.tanush.stashr.hub.whatsapp.WhatsAppAccessibility
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/**
 * Jarvis controlling the app in front of the tablet (the floating bubble, ui/JarvisBubble.kt).
 *
 * Everyday commands are understood here, at once and without the network ([parse]): next / previous / pause / volume, "play
 * bhakti songs" (YouTube Music, or YouTube when it is in front), "open WhatsApp", "open Mukta's chat", "send hello to Mukta",
 * "type …", "search …", back / home / scroll. Anything else goes to Stashr's server one screen at a time
 * (POST /home/agent/jarvis/screen, server/utils/screenAgent.js): the model sees what is on the screen and answers with taps,
 * typing and scrolling, up to [MAX_STEPS] times. Questions that are not about the screen go to Jarvis as usual.
 *
 * Messages are never sent without a "yes": the text is put in the chat and [Result.confirm] presses Send.
 */
object ScreenAgent {
    private const val TAG = "StashrAgent"
    const val MAX_STEPS = 8
    const val WA = "com.whatsapp"
    const val YT = "com.google.android.youtube"
    const val YTM = "com.google.android.apps.youtube.music"

    /** What a command became: the reply to say, and (for a message) what "yes" does. */
    class Result(val reply: String, val confirm: (() -> String)? = null, val jarvis: Boolean = false)

    sealed class Quick {
        data class Media(val action: String) : Quick()
        data class Play(val query: String, val where: String) : Quick()            // where: "youtube", "ytmusic" or "" (the app in front decides)
        data class OpenApp(val name: String) : Quick()
        data class WaChat(val name: String) : Quick()
        data class WaSend(val name: String?, val text: String) : Quick()           // name null: the chat that is open
        data class Nav(val action: String) : Quick()                               // back, home, scroll_down, scroll_up, recents
        data class Type(val text: String) : Quick()
        data class Search(val query: String) : Quick()
    }

    private fun clean(s: String): String = s.lowercase(Locale.ROOT)
        .replace(Regex("""^\s*(hey\s+|ok\s+|okay\s+)?jarvis[\s,]*"""), "")
        .replace(Regex("""[?!.,]+\s*$"""), "").replace(Regex("""\s+"""), " ").trim()
        .replace(Regex("""^(please|zara|plz)\s+"""), "").replace(Regex("""\s+(please|plz|na)$"""), "")

    private val OTHER_DEVICE = Regex("""\b(tv|television|t\.v|laptop|mac|macbook|computer|speaker|fan|ac|light|lights|bulb|geyser|alarm|reminder|timer|rupees?|rs|money|paise|upi|payment)\b""")
    private val MEDIA_WORDS = Regex("""^(music|song|songs|the music|the song|it|this|gaana|gaane|video|the video|something|kuch|kuch bhi)$""")

    /** The command as one of the quick ones, or null (then the model on the server decides). Pure. */
    fun parse(raw: String, front: String = ""): Quick? {
        val n = clean(raw)
        if (n.isEmpty()) return null
        // The TV, the Mac, the house and money are Jarvis's (the server's), never the tablet's own music or volume.
        if (OTHER_DEVICE.containsMatchIn(n)) return null
        val wa = front == WA || front == "com.whatsapp.w4b"
        // ── media ──
        if (Regex("""^(next|skip|agla|agla wala|next one)( (song|track|video|gaana|one))?( (please|chalao|lagao))?$|^(play|change|badlo|badal do)? ?(the )?next (song|track|video)$|^(skip|change)( this)?( (song|track|video|gaana))?$|^gaana badlo$|^(agla|next) gaana( (chalao|lagao|bajao))?$""").matches(n)) return Quick.Media("next")
        if (Regex("""^(previous|prev|pichla|last|back)( (song|track|video|gaana|one))$|^previous$|^(play )?(the )?(previous|last|pichla) (song|track|video|gaana)( (chalao|lagao))?$""").matches(n)) return Quick.Media("previous")
        if (Regex("""^(pause|stop|ruko|roko|band karo|chup)( (it|this|the music|music|the song|song|the video|video|gaana|playback))?( karo| kar do)?$|^(music|song|gaana|video) (pause|stop|band|roko|ruko)( karo| kar do)?$""").matches(n)) return Quick.Media("pause")
        if (Regex("""^(play|resume|continue|start|chalao|chalu karo)( (it|this|the music|music|the song|song|the video|video|gaana|again|playing))?$|^(music|song|gaana|video) (play|resume|chalao|chalu)( karo| kar do)?$""").matches(n)) return Quick.Media("play")
        if (Regex("""\b(volume|awaaz|awaz|aawaz|sound)\b.*\b(up|badhao|badha do|increase|tez|zyada|louder|high)\b|^(louder|increase the volume|turn it up)$""").containsMatchIn(n)) return Quick.Media("volume_up")
        if (Regex("""\b(volume|awaaz|awaz|aawaz|sound)\b.*\b(down|kam|ghatao|decrease|lower|dheere|low)\b|^(quieter|lower the volume|turn it down)$""").containsMatchIn(n)) return Quick.Media("volume_down")
        if (Regex("""^(unmute)( it| the sound| volume)?$""").matches(n)) return Quick.Media("unmute")
        if (Regex("""^(mute)( it| the sound| volume)?$""").matches(n)) return Quick.Media("mute")
        // ── navigation ──
        if (Regex("""^(go )?back$|^peeche( jao| chalo)?$|^wapas( jao)?$""").matches(n)) return Quick.Nav("back")
        if (Regex("""^(go )?(to )?(the )?home( screen)?$|^close (this|the app|this app|it)$|^band karo ye$""").matches(n)) return Quick.Nav("home")
        if (Regex("""^scroll( down)?$|^neeche( karo| scroll karo)?$|^(go )?down$""").matches(n)) return Quick.Nav("scroll_down")
        if (Regex("""^scroll up$|^upar( karo| scroll karo)?$|^(go )?up$""").matches(n)) return Quick.Nav("scroll_up")
        if (Regex("""^(recent apps|recents|show recent apps)$""").matches(n)) return Quick.Nav("recents")
        // ── WhatsApp: messages ──
        Regex("""^(?:send|bhejo)\s+(?:a\s+)?(?:message\s+|msg\s+)?(?:to\s+)([a-z][a-z .]{1,30}?)\s+(?:saying|that|ki|:)\s+(.+?)(?:\s+on whatsapp)?$""").matchEntire(n)?.let { return Quick.WaSend(it.groupValues[1].trim(), it.groupValues[2].trim()) }
        Regex("""^(?:send|bhejo)\s+(.+?)\s+to\s+([a-z][a-z .]{1,30}?)(?:\s+on whatsapp)?$""").matchEntire(n)?.let { return Quick.WaSend(it.groupValues[2].trim(), it.groupValues[1].trim()) }
        Regex("""^(?:message|msg|text|whatsapp)\s+([a-z][a-z .]{1,30}?)\s+(?:saying|that|ki|:)\s+(.+)$""").matchEntire(n)?.let { return Quick.WaSend(it.groupValues[1].trim(), it.groupValues[2].trim()) }
        Regex("""^([a-z][a-z .]{1,30}?)\s+ko\s+(?:whatsapp\s+(?:pe|par)\s+)?(.+?)\s+(?:bhejo|bhej do|bolo|bol do|message karo|likh do|likho)$""").matchEntire(n)?.let { return Quick.WaSend(it.groupValues[1].trim(), it.groupValues[2].trim().removeSuffix(" ki").trim()) }
        if (wa) {
            Regex("""^tell\s+([a-z][a-z .]{1,30}?)\s+(?:that\s+)?(.+)$""").matchEntire(n)?.let { if (it.groupValues[1] != "me") return Quick.WaSend(it.groupValues[1].trim(), it.groupValues[2].trim()) }
            Regex("""^(?:send|reply|type and send|write and send)\s+(.+)$""").matchEntire(n)?.let { return Quick.WaSend(null, it.groupValues[1].trim()) }
        }
        // ── WhatsApp: open a chat ──
        Regex("""^open\s+(?:the\s+)?(?:chat\s+(?:of|with)\s+)([a-z][a-z .]{1,30}?)(?:\s+on whatsapp)?$""").matchEntire(n)?.let { return Quick.WaChat(it.groupValues[1].trim()) }
        Regex("""^open\s+([a-z][a-z .]{1,30}?)(?:'s|s)?\s+(?:whatsapp\s+)?chat(?:\s+on whatsapp)?$""").matchEntire(n)?.let { return Quick.WaChat(it.groupValues[1].trim().removeSuffix("'")) }
        Regex("""^([a-z][a-z .]{1,30}?)\s+(?:ki|ka|ke)\s+(?:whatsapp\s+)?chat\s+(?:kholo|open karo|open|khol do|dikhao)$""").matchEntire(n)?.let { return Quick.WaChat(it.groupValues[1].trim()) }
        Regex("""^(?:open\s+)?whatsapp\s+(?:chat\s+)?(?:of|with|for)\s+([a-z][a-z .]{1,30})$""").matchEntire(n)?.let { return Quick.WaChat(it.groupValues[1].trim()) }
        // ── typing and searching in the app in front ──
        Regex("""^(?:type|write|likho)\s+(.+)$""").matchEntire(n)?.let { return Quick.Type(it.groupValues[1]) }
        Regex("""^(?:search(?:\s+for)?|find|dhundo|dhoondo)\s+(.+?)(?:\s+on (youtube|yt))?$""").matchEntire(n)?.let { return if (it.groupValues[2].isNotEmpty()) Quick.Play(it.groupValues[1].trim(), "youtube_search") else Quick.Search(it.groupValues[1].trim()) }
        Regex("""^(.+?)\s+(?:search karo|search kar do|dhundo|dhoondo)$""").matchEntire(n)?.let { return Quick.Search(it.groupValues[1].trim()) }
        // ── play something ──
        val onYt = Regex("""\s+(?:on|in|par|pe)\s+(youtube music|yt music|youtube|yt)$""")
        val target = onYt.find(n)?.groupValues?.get(1)?.let { if (it.contains("music")) "ytmusic" else "youtube" } ?: ""
        val m = n.replace(onYt, "")
        (Regex("""^(?:play|bajao|lagao|chalao|sunao|put on)\s+(?:some\s+)?(.+)$""").matchEntire(m) ?: Regex("""^(.+?)\s+(?:play|bajao|lagao|chalao|sunao)(?:\s+(?:karo|kar do|do))?$""").matchEntire(m))?.let {
            val q = it.groupValues[1].trim()
            if (q.isNotEmpty() && !MEDIA_WORDS.matches(q)) return Quick.Play(q, target)
        }
        // ── open an app (in WhatsApp, "open Mukta" is a chat unless an app has exactly that name) ──
        (Regex("""^(?:open|launch|start)\s+(?:the\s+)?(.+?)(?:\s+app)?$""").matchEntire(n) ?: Regex("""^(.+?)(?:\s+app)?\s+(?:kholo|khol do|open karo|chalu karo|chala do)$""").matchEntire(n))?.let {
            val name = it.groupValues[1].trim()
            return if (wa) Quick.WaChat(name).takeIf { name.split(" ").size <= 3 } ?: Quick.OpenApp(name) else Quick.OpenApp(name)
        }
        return null
    }

    /* ───────── doing it ───────── */

    private fun svc(): WhatsAppAccessibility? = WhatsAppAccessibility.instance
    private fun sleep(ms: Long) = try { Thread.sleep(ms) } catch (_: InterruptedException) {}

    /** Runs a command on the tablet; blocking (call it off the main thread). `status` gets short progress lines. */
    fun run(ctx: Context, text: String, status: (String) -> Unit = {}): Result {
        val front = FrontApp.pkg
        val q = parse(text, front)
        Log.i(TAG, "command in $front -> ${q?.javaClass?.simpleName ?: "model"}")
        return try {
            when (q) {
                is Quick.Media -> Result(main { TabletActions.media(ctx, q.action) })
                is Quick.Play -> play(ctx, q, front, status)
                is Quick.OpenApp -> {
                    // In WhatsApp, "open Mukta" falls back to the chat when no app has that name.
                    try { Result(main { AppLauncher.open(ctx, q.name) }) } catch (e: IllegalArgumentException) { if (front == WA) waChat(ctx, q.name, status) else throw e }
                }
                is Quick.WaChat -> {
                    // "open X" in WhatsApp where X is really an app ("open youtube"): the app.
                    if (front == WA && AppLauncher.exactApp(ctx, q.name)) Result(main { AppLauncher.open(ctx, q.name) }) else waChat(ctx, q.name, status)
                }
                is Quick.WaSend -> waSend(ctx, q.name, q.text, status)
                is Quick.Nav -> Result(nav(q.action))
                is Quick.Type -> Result(if (typeFocused(q.text)) "Typed." else "There's no text box on the screen.")
                is Quick.Search -> search(ctx, q.query, front, status)
                null -> model(ctx, text, status)
            }
        } catch (e: Exception) { Log.w(TAG, "failed: ${e.message}"); Result(e.message ?: "That didn't work.") }
    }

    private fun <T> main(block: () -> T): T {
        if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) return block()
        val latch = java.util.concurrent.CountDownLatch(1)
        var out: Result1<T>? = null
        android.os.Handler(android.os.Looper.getMainLooper()).post { out = try { Result1(block(), null) } catch (e: Exception) { Result1(null, e) }; latch.countDown() }
        latch.await(10, java.util.concurrent.TimeUnit.SECONDS)
        val r = out ?: throw IllegalStateException("The tablet was busy")
        r.error?.let { throw it }
        @Suppress("UNCHECKED_CAST") return r.value as T
    }
    private class Result1<T>(val value: T?, val error: Exception?)

    private fun nav(action: String): String {
        val s = svc() ?: return "Turn on Stashr Hub in Accessibility settings first."
        return when (action) {
            "back" -> { s.global(AccessibilityService.GLOBAL_ACTION_BACK); "Back." }
            "home" -> { s.global(AccessibilityService.GLOBAL_ACTION_HOME); "Home." }
            "recents" -> { s.global(AccessibilityService.GLOBAL_ACTION_RECENTS); "Recent apps." }
            "scroll_up", "scroll_down" -> if (scroll(action == "scroll_down")) "Scrolled." else "Nothing to scroll here."
            else -> "Done."
        }
    }

    private fun scroll(down: Boolean): Boolean {
        val s = svc() ?: return false
        val root = s.activeRoot() ?: return false
        val list = biggestScrollable(root)
        if (list != null && list.performAction(if (down) AccessibilityNodeInfo.ACTION_SCROLL_FORWARD else AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)) return true
        val r = Rect(); root.getBoundsInScreen(r)
        val x = r.exactCenterX(); val h = r.height()
        return if (down) s.swipe(x, r.top + h * 0.75f, x, r.top + h * 0.3f) else s.swipe(x, r.top + h * 0.3f, x, r.top + h * 0.75f)
    }

    private fun biggestScrollable(n: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        var best: AccessibilityNodeInfo? = null; var area = 0
        fun walk(x: AccessibilityNodeInfo?, d: Int) {
            if (x == null || d > 30) return
            if (x.isScrollable && x.isVisibleToUser) { val r = Rect(); x.getBoundsInScreen(r); val a = r.width() * r.height(); if (a > area) { area = a; best = x } }
            for (i in 0 until x.childCount) walk(x.getChild(i), d + 1)
        }
        walk(n, 0)
        return best
    }

    private fun setText(n: AccessibilityNodeInfo, text: String): Boolean {
        n.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        return n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) })
    }

    private fun typeFocused(text: String): Boolean {
        val root = svc()?.activeRoot() ?: return false
        val f = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable } ?: firstEditable(root) ?: return false
        return setText(f, text)
    }

    private fun firstEditable(n: AccessibilityNodeInfo?, d: Int = 0): AccessibilityNodeInfo? {
        if (n == null || d > 30) return null
        if (n.isEditable && n.isVisibleToUser) return n
        for (i in 0 until n.childCount) firstEditable(n.getChild(i), d + 1)?.let { return it }
        return null
    }

    /** Presses the keyboard's search / enter on the focused field (Android 11+), else Enter as a key. */
    private fun pressEnter(): Boolean {
        val root = svc()?.activeRoot() ?: return false
        val f = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            val ime = AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id
            if (f.actionList.any { it.id == ime } && f.performAction(ime)) return true
        }
        return false
    }

    /* ── music ── */
    private fun play(ctx: Context, q: Quick.Play, front: String, status: (String) -> Unit): Result {
        val where = q.where.ifEmpty { if (front == YT) "youtube" else "ytmusic" }
        if (where == "youtube" || where == "youtube_search") {
            status("Searching YouTube for ${q.query}…")
            main { ctx.startActivity(Intent(Intent.ACTION_SEARCH).setPackage(YT).putExtra("query", q.query).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)); PinGate.allow(YT) }
            if (where == "youtube_search") return Result("Here are the results for ${q.query}.")
            // The first video of the results is tapped (a few tries while the list loads).
            for (i in 0 until 12) {
                sleep(700)
                val root = svc()?.rootOf(YT) ?: continue
                val video = firstVideo(root)
                // Newer YouTube puts the duration on a label over the thumbnail that is not clickable itself: a tap there plays it.
                if (video != null && (if (video.isClickable) svc()?.press(video) else svc()?.tapNode(video)) == true) return Result("Playing ${q.query} on YouTube.")
            }
            return Result("Here are the YouTube results for ${q.query}.")
        }
        return Result(main { com.tanush.stashr.hub.voice.Music.play(ctx, q.query) }.let { if (it.startsWith("Playing")) "Playing ${q.query}." else it })
    }

    /** The first video in YouTube's results: a row or thumbnail label whose description has a duration ("… 4 minutes …" or "- 3:45 -"). */
    private fun firstVideo(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        val dur = Regex("""\b(\d+ (minutes?|seconds?|hours?))\b|\b\d{1,2}:\d{2}\b""")
        var hit: AccessibilityNodeInfo? = null
        fun walk(n: AccessibilityNodeInfo?, d: Int) {
            if (n == null || hit != null || d > 40) return
            val desc = n.contentDescription?.toString().orEmpty()
            val row = n.isClickable && desc.length > 12
            val label = !n.isClickable && Regex("""^(\d+ hours?, )?\d+ minutes?(, \d+ seconds?)?$|^\d+ seconds?$""").matches(desc)
            if (n.isVisibleToUser && (row || label) && dur.containsMatchIn(desc) && !desc.contains("Shorts", true)) { hit = n; return }
            for (i in 0 until n.childCount) walk(n.getChild(i), d + 1)
        }
        walk(root, 0)
        return hit
    }

    private fun search(ctx: Context, query: String, front: String, status: (String) -> Unit): Result {
        if (front == YT) return play(ctx, Quick.Play(query, "youtube_search"), front, status)
        if (front == YTM) return play(ctx, Quick.Play(query, "ytmusic"), front, status)
        // Any other app: its own search box, by the model (it sees where the search button is).
        return model(ctx, "search for $query", status)
    }

    /* ── WhatsApp ── */
    private fun waRoot(): AccessibilityNodeInfo? = svc()?.rootOf(WA)
    private fun waNode(id: String): AccessibilityNodeInfo? = svc()?.allRoots()?.asSequence()?.filter { it.packageName?.toString() == WA }
        ?.flatMap { it.findAccessibilityNodeInfosByViewId("$WA:id/$id").orEmpty().asSequence() }?.firstOrNull { it.isVisibleToUser }

    /** The name of the chat open now ("" when none). */
    private fun openChatName(): String = waNode("conversation_contact_name")?.text?.toString().orEmpty()

    private fun sameName(a: String, b: String): Boolean { val x = AppLauncher.key(a); val y = AppLauncher.key(b); return x.isNotEmpty() && y.isNotEmpty() && (x.contains(y) || y.contains(x)) }

    /** Opens WhatsApp and the chat whose name matches: the search box, the name, the first matching row. Returns the chat's name. */
    private fun openChat(ctx: Context, name: String, status: (String) -> Unit): String {
        if (svc() == null) throw IllegalStateException("Turn on Stashr Hub in Accessibility settings first.")
        if (sameName(openChatName(), name)) return openChatName()
        status("Opening $name's chat…")
        if (FrontApp.pkg != WA) {
            main { ctx.startActivity(ctx.packageManager.getLaunchIntentForPackage(WA)!!.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            for (i in 0 until 15) { sleep(300); if (waRoot() != null) break }
        }
        // Get to the chat list's search bar (Back from a chat on a phone-sized layout).
        var bar: AccessibilityNodeInfo? = null
        for (i in 0 until 4) {
            bar = waNode("search_input") ?: waNode("search_bar_inner_layout") ?: waNode("menuitem_search") ?: waNode("my_search_bar")
            if (bar != null) break
            svc()?.global(AccessibilityService.GLOBAL_ACTION_BACK); sleep(600)
        }
        if (bar == null) throw IllegalStateException("I couldn't find WhatsApp's search")
        if (!bar.isEditable) { svc()?.press(bar); for (i in 0 until 10) { sleep(250); if (waNode("search_input") != null) break } }
        val input = waNode("search_input") ?: firstEditable(waRoot()) ?: throw IllegalStateException("I couldn't type in WhatsApp's search")
        setText(input, name)
        // The first row whose name matches (not the search box itself).
        for (i in 0 until 12) {
            sleep(400)
            val rows = svc()?.allRoots().orEmpty().filter { it.packageName?.toString() == WA }.flatMap {
                (it.findAccessibilityNodeInfosByViewId("$WA:id/conversations_row_contact_name").orEmpty() + it.findAccessibilityNodeInfosByViewId("$WA:id/contactpicker_row_name").orEmpty())
            }.filter { it.isVisibleToUser && !it.isEditable }
            val row = rows.firstOrNull { sameName(it.text?.toString().orEmpty(), name) } ?: if (i >= 6) rows.firstOrNull() else null
            if (row != null) {
                val title = row.text?.toString().orEmpty()
                svc()?.press(row)
                for (j in 0 until 10) { sleep(300); if (waNode("entry") != null && sameName(openChatName(), title)) return openChatName() }
                if (waNode("entry") != null) return openChatName().ifEmpty { title }
            }
        }
        throw IllegalStateException("I couldn't find a chat called $name")
    }

    private fun waChat(ctx: Context, name: String, status: (String) -> Unit): Result = Result("Opened ${openChat(ctx, name, status)}.")

    /** Puts the message in the chat and asks; "yes" presses Send (it is never sent by itself). */
    private fun waSend(ctx: Context, name: String?, text: String, status: (String) -> Unit): Result {
        val who = if (name != null) openChat(ctx, name, status) else openChatName().ifEmpty { throw IllegalStateException("Open a chat first, or say who to send it to") }
        val entry = waNode("entry") ?: throw IllegalStateException("I couldn't find the message box")
        val msg = text.replaceFirstChar { it.uppercase() }
        setText(entry, msg)
        return Result("Send “$msg” to $who?", confirm = {
            val send = (0 until 8).firstNotNullOfOrNull { sleep(if (it == 0) 0 else 250); waNode("send") }
            if (send != null && svc()?.press(send) == true) "Sent to $who." else "I couldn't press Send."
        })
    }

    /* ── anything else: the model on the server, one screen at a time ── */

    /** The screen as short numbered elements for the model, and the nodes to act on. */
    private fun snapshot(): Pair<JSONArray, List<AccessibilityNodeInfo>> {
        val nodes = ArrayList<AccessibilityNodeInfo>(); val out = JSONArray()
        val root = svc()?.activeRoot() ?: return out to nodes
        fun walk(n: AccessibilityNodeInfo?, d: Int) {
            if (n == null || d > 40 || nodes.size >= 150) return
            if (n.isVisibleToUser) {
                val t = n.text?.toString()?.trim().orEmpty().take(70)
                val ds = n.contentDescription?.toString()?.trim().orEmpty().take(70)
                val id = n.viewIdResourceName?.substringAfter(":id/").orEmpty()
                val hint = if (android.os.Build.VERSION.SDK_INT >= 26) n.hintText?.toString().orEmpty().take(40) else ""
                val useful = n.isClickable || n.isEditable || n.isScrollable || n.isLongClickable || t.isNotEmpty() || ds.isNotEmpty()
                if (useful) {
                    val o = JSONObject()
                    if (t.isNotEmpty() && !n.isPassword) o.put("t", t)
                    if (ds.isNotEmpty()) o.put("d", ds)
                    if (hint.isNotEmpty()) o.put("h", hint)
                    if (id.isNotEmpty()) o.put("id", id)
                    o.put("k", n.className?.toString()?.substringAfterLast('.').orEmpty())
                    if (n.isClickable) o.put("c", 1); if (n.isEditable) o.put("e", 1); if (n.isScrollable) o.put("s", 1); if (n.isFocused) o.put("f", 1)
                    out.put(o); nodes.add(n)
                }
            }
            for (i in 0 until n.childCount) walk(n.getChild(i), d + 1)
        }
        walk(root, 0)
        return out to nodes
    }

    private val RISKY = Regex("""\b(send|pay|payment|buy|purchase|order|place order|checkout|delete|remove|post|publish|transfer|confirm|subscribe|install|uninstall|log ?out|sign ?out|call|video call|block|report)\b""", RegexOption.IGNORE_CASE)
    private fun risky(n: AccessibilityNodeInfo): Boolean {
        val id = n.viewIdResourceName?.substringAfter(":id/").orEmpty()
        if (Regex("""^(send|send_media_btn|send_button|btn_send|pay|buy)""", RegexOption.IGNORE_CASE).containsMatchIn(id)) return true
        val label = "${n.text ?: ""} ${n.contentDescription ?: ""}"
        return label.length <= 40 && RISKY.containsMatchIn(label)
    }

    private fun model(ctx: Context, text: String, status: (String) -> Unit): Result =
        try { modelSteps(ctx, text, status) } catch (e: java.io.IOException) { Result("", jarvis = true) } catch (e: ApiError) { Result("", jarvis = true) }

    private fun modelSteps(ctx: Context, text: String, status: (String) -> Unit): Result {
        if (svc() == null) return Result("", jarvis = true)
        val history = JSONArray()
        var said = ""
        for (step in 1..MAX_STEPS) {
            val (shown, nodes) = snapshot()
            val front = FrontApp.pkg
            val label = try { ctx.packageManager.getApplicationLabel(ctx.packageManager.getApplicationInfo(front, 0)).toString() } catch (e: Exception) { front }
            if (step == 1) status("Thinking…")
            val plan = Api(ctx).post("/home/agent/jarvis/screen", JSONObject().put("command", text).put("app", front).put("label", label)
                .put("nodes", shown).put("history", history).put("step", step), timeoutMs = 45000)
            if (plan.optBoolean("jarvis")) return Result("", jarvis = true)
            said = plan.optString("say").ifEmpty { said }
            val acts = plan.optJSONArray("actions") ?: JSONArray()
            if (said.isNotEmpty() && !plan.optBoolean("done")) status(said)
            for (i in 0 until acts.length()) {
                val a = acts.optJSONObject(i) ?: continue
                val node = a.optInt("i", -1).let { if (it in nodes.indices) nodes[it] else null }
                // A tap that sends, pays, buys, deletes or posts is never done by the model alone: it asks first.
                if (a.optString("do") == "tap" && node != null && risky(node)) {
                    val label = (node.text ?: node.contentDescription ?: node.viewIdResourceName?.substringAfter(":id/") ?: "that").toString().take(40)
                    val target = node
                    return Result(said.ifEmpty { "Press $label?" }.let { if (it.endsWith("?")) it else "$it Press $label?" }, confirm = {
                        if (svc()?.press(target) == true) "Done." else "I couldn't press $label."
                    })
                }
                val did = when (a.optString("do")) {
                    "tap" -> node?.let { svc()?.press(it) } ?: false
                    "long_press" -> node?.let { var c: AccessibilityNodeInfo? = it; var ok = false; var h = 0; while (c != null && h < 5 && !ok) { ok = c.isLongClickable && c.performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK); c = c.parent; h++ }; ok } ?: false
                    "type" -> (node?.takeIf { it.isEditable } ?: svc()?.activeRoot()?.let { firstEditable(it) })?.let { setText(it, a.optString("text")) } ?: false
                    "enter" -> pressEnter()
                    "scroll" -> scroll(a.optString("dir") != "up")
                    "back" -> svc()?.global(AccessibilityService.GLOBAL_ACTION_BACK) ?: false
                    "home" -> svc()?.global(AccessibilityService.GLOBAL_ACTION_HOME) ?: false
                    "open_app" -> try { main { AppLauncher.open(ctx, a.optString("app")) }; true } catch (e: Exception) { false }
                    "media" -> try { main { TabletActions.media(ctx, a.optString("action")) }; true } catch (e: Exception) { false }
                    "play" -> { play(ctx, Quick.Play(a.optString("query"), ""), FrontApp.pkg, status); true }
                    "wait" -> { sleep(1200); true }
                    else -> false
                }
                history.put("${a.optString("do")}${if (node != null) " " + (node.text ?: node.contentDescription ?: node.viewIdResourceName ?: "") else ""}${if (a.has("text")) " '" + a.optString("text").take(40) + "'" else ""}${if (did) "" else " (failed)"}")
                sleep(if (a.optString("do") == "open_app") 1500 else 650)
            }
            if (plan.optBoolean("done") || acts.length() == 0) return Result(said.ifEmpty { "Done." })
        }
        return Result(said.ifEmpty { "I tried, but couldn't finish that." })
    }
}

/** The app in front of the tablet (from the accessibility service's window changes). */
object FrontApp {
    @Volatile var pkg: String = ""
        private set
    @Volatile var at = 0L
        private set
    /** Windows that are not "an app in front": the status bar, keyboards, Android's own pickers. */
    private val IGNORE = setOf("com.android.systemui", "com.samsung.android.honeyboard", "com.google.android.inputmethod.latin", "android",
        "com.samsung.android.app.aodservice", "com.android.permissioncontroller", "com.google.android.permissioncontroller")
    fun seen(p: String?): Boolean {
        if (p.isNullOrEmpty() || p in IGNORE || p == pkg) return false
        pkg = p; at = System.currentTimeMillis(); return true
    }
}
