package com.tanush.stashr.hub.linkedin

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.view.accessibility.AccessibilityNodeInfo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * Naukri auto-apply on the home tablet (commands nk_search / nk_apply from Stashr, utils/naukri.js). It shares LinkedIn's
 * tablet lock, hard stop, own thread and run log (LinkedInRunner.run), and the answer model on the server.
 *
 *  - search: opens Naukri's search link, reads the job cards over a few screens and sends them to Stashr.
 *  - apply: finds the job's card, opens it, reads it. A dry run stops there (Naukri has no review page: Apply sends). With real
 *    applying on, it presses Apply and handles what follows: applied, the recruiter questions chat (answered through Stashr like
 *    a LinkedIn page), or "apply on company site".
 *
 * Naukri is a classic Android app with stable view ids (tvDesignation, tvCompanyName, btnApply, tvApply...), shown letterboxed in
 * the middle of the tablet: everything is pressed with click actions, never by screen position.
 */
object NaukriRunner {
    private const val TAG = "StashrNaukri"
    const val PKG = "naukriApp.appModules.login"

    private val lines = java.util.Collections.synchronizedList(ArrayList<JSONObject>())
    private var step = ""
    private fun line(level: String, msg: String) { if (lines.size < 400) lines.add(JSONObject().put("at", System.currentTimeMillis()).put("level", level).put("step", step).put("msg", msg.take(1500))) }
    private fun li(msg: String) { Log.i(TAG, msg); line("info", msg) }
    private fun lw(msg: String) { Log.w(TAG, msg); line("warn", msg) }

    /* ---------------- the Naukri screen ---------------- */
    private fun roots(): List<AccessibilityNodeInfo> = LiScreen.svc()?.allRoots()?.filter { it.packageName?.toString() == PKG }.orEmpty()
    private fun nodes(): List<AccessibilityNodeInfo> = roots().flatMap { LiScreen.all(it) }
    private fun id(n: AccessibilityNodeInfo) = n.viewIdResourceName?.substringAfter(":id/").orEmpty()
    private fun byId(name: String, from: List<AccessibilityNodeInfo> = nodes()) = from.filter { id(it) == name }
    private fun text(n: AccessibilityNodeInfo?) = LiScreen.txt(n)
    private fun summary() = nodes().map { text(it).ifEmpty { LiScreen.desc(it) } }.filter { it.isNotEmpty() }.distinct().take(25).joinToString(" | ").take(400)
    private fun click(n: AccessibilityNodeInfo?): Boolean {
        var cur = n; var hops = 0
        while (cur != null && hops < 6) { if (cur.isClickable && cur.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true; cur = cur.parent; hops++ }
        return false
    }
    /** The Naukri window on the screen (the app runs letterboxed in the middle of the tablet). */
    private fun windowRect(): android.graphics.Rect? = try {
        LiScreen.svc()?.windows?.firstOrNull { it.root?.packageName?.toString() == PKG }?.let { w -> android.graphics.Rect().also { w.getBoundsInScreen(it) } }
    } catch (e: Exception) { null }

    /** One screen further down: the list's scroll action, else a finger swipe inside Naukri's window. -> false at the end. */
    private suspend fun scrollDown(): Boolean {
        val before = nodes().filter { id(it) == "tvDesignation" }.joinToString("|") { text(it) }
        val list = nodes().filter { it.isScrollable && it.isVisibleToUser }.maxByOrNull { LiScreen.bounds(it).height() }
        if (list != null && list.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) {
            delay(1_000 + (Math.random() * 600).toLong())
            if (nodes().filter { id(it) == "tvDesignation" }.joinToString("|") { text(it) } != before) return true
        }
        val w = windowRect() ?: return false
        LiScreen.svc()?.swipe(w.exactCenterX(), w.top + w.height() * 0.78f, w.exactCenterX(), w.top + w.height() * 0.28f, 450)
        delay(1_300 + (Math.random() * 600).toLong())
        return nodes().filter { id(it) == "tvDesignation" }.joinToString("|") { text(it) } != before
    }

    class Card(val title: String, val company: String, val location: String, val experience: String, val node: AccessibilityNodeInfo)
    private val EXP = Regex("^\\d+\\s*-\\s*\\d+\\s*Yrs?$|^\\d+\\+?\\s*Yrs?$", RegexOption.IGNORE_CASE)
    private fun cards(): List<Card> = byId("parent_jobs_tuple").mapNotNull { c ->
        val inner = LiScreen.all(c)
        val title = inner.firstOrNull { id(it) == "tvDesignation" }?.let { text(it) }.orEmpty()
        val company = inner.firstOrNull { id(it) == "tvCompanyName" }?.let { text(it) }.orEmpty()
        if (title.isEmpty() || company.isEmpty()) return@mapNotNull null
        val labels = inner.filter { id(it) == "tvPlaceholderLabel" }.map { text(it) }
        Card(title, company, labels.firstOrNull { !EXP.matches(it) && !it.contains("disclosed", true) && !Regex("lacs|lpa|₹|\\d+(\\.\\d+)?\\s*-\\s*\\d", RegexOption.IGNORE_CASE).containsMatchIn(it) }.orEmpty(),
            labels.firstOrNull { EXP.matches(it) }.orEmpty(), c)
    }

    private fun searchUrl(keywords: String, location: String): String {
        val slug = { s: String -> s.lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-') }
        return "https://www.naukri.com/${slug(keywords)}-jobs" + if (location.isNotBlank()) "-in-${slug(location)}" else ""
    }
    private suspend fun openSearch(ctx: Context, keywords: String, location: String) {
        ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(searchUrl(keywords, location))).setPackage(PKG).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP))
        if (!LinkedInRunner.waitFor(20_000) { cards().isNotEmpty() || nodes().any { id(it) == "textViewHelperText" } })
            throw LinkedInRunner.Stop("failed: Naukri's search did not open (screen: ${summary()}). Is Naukri signed in?")
        delay(1_200)
    }

    /* ---------------- browse: search and apply on the spot ---------------- */
    private const val BROWSE_MS = 9 * 60_000L
    private suspend fun browse(ctx: Context, args: JSONObject, backend: LinkedInRunner.Backend): String = LinkedInRunner.run(ctx) {
        val kw = args.optString("keywords"); val loc = args.optString("location"); val submit = args.optBoolean("submit", false)
        val started = System.currentTimeMillis()
        openSearch(ctx, kw, loc)
        val seen = HashSet<String>()
        var opened = 0; var applied = 0; var external = 0; var still = 0
        fun key(c: Card) = c.title + "|" + c.company
        fun norm(x: String, n: Int) = x.lowercase().filter { it in 'a'..'z' || it in '0'..'9' }.take(n)
        val known = HashSet<String>().also { set -> args.optJSONArray("known")?.let { a -> for (i in 0 until a.length()) set.add(a.optString(i)) } }
        var passed = 0
        fun pageText() = nodes().filter { it.isVisibleToUser }.map { text(it) }.filter { it.isNotEmpty() }.distinct().joinToString("\n").take(12_000)
        while (System.currentTimeMillis() - started < BROWSE_MS && opened < 25) {
            LinkedInRunner.checkYield()
            val card = cards().firstOrNull { key(it) !in seen }
            if (card == null) { if (++still > 2 || !scrollDown()) break; delay(1_200); continue }
            still = 0; seen.add(key(card))
            if ("${norm(card.title, 40)}|${norm(card.company, 20)}" in known) { passed++; continue }   // handled before: not opened
            click(card.node) || click(LiScreen.all(card.node).firstOrNull { id(it) == "tvDesignation" })
            if (!LinkedInRunner.waitFor(12_000) { nodes().any { id(it) == "tv_title" || id(it) == "tvApply" } }) { lw("browse: ${card.title} did not open"); continue }
            delay(1_200); opened++
            val verdict = withContext(Dispatchers.IO) { backend.post("/home/agent/linkedin/consider", JSONObject().put("platform", "naukri").put("title", card.title).put("company", card.company)
                .put("location", card.location).put("keywords", kw).put("submit", submit).put("description", pageText() + "\n" + card.experience)) }
            if (verdict.optBoolean("apply")) {
                val jobId = verdict.optString("jobId")
                lines.clear(); step = "start"
                val one = JSONObject().put("jobId", jobId).put("title", card.title).put("company", card.company).put("submit", submit).put("opened", true).put("myYears", args.optDouble("myYears", 1.0))
                val result = try { applyRun(ctx, one, backend, inRun = true) } catch (e: LinkedInRunner.Yield) { throw e } catch (e: Exception) { "failed: ${e.message}" }
                line(if (result.startsWith("applied") || result.startsWith("ready")) "info" else "warn", "RESULT: $result")
                val arr = JSONArray(); synchronized(lines) { lines.forEach { arr.put(it) } }; lines.clear()
                try { withContext(Dispatchers.IO) { backend.post("/home/agent/linkedin/log", JSONObject().put("jobId", jobId).put("lines", arr)) } } catch (e: Exception) { }
                withContext(Dispatchers.IO) { backend.post("/home/agent/linkedin/outcome", JSONObject().put("jobId", jobId).put("message", result).put("submit", submit)) }
                if (result.startsWith("applied") || result.startsWith("ready")) applied++
                if (result.startsWith("external")) external++
                if (result.startsWith("yield") || result.startsWith("limit")) break
                delay(1_000)
            } else {
                li("browse: ${card.title} @ ${card.company}: ${verdict.optString("why")}")
                if (verdict.optBoolean("stop")) break
            }
            // Back to the list; when it does not come back, the search is opened again.
            if (cards().isEmpty()) { LiScreen.svc()?.back(); delay(1_200) }
            if (cards().isEmpty()) openSearch(ctx, kw, loc)
        }
        val arr = JSONArray(); synchronized(lines) { lines.forEach { arr.put(it) } }
        "Browsed “$kw”: opened $opened, applied $applied, company-site $external (passed $passed known)"
    }

    /* ---------------- search ---------------- */
    suspend fun search(ctx: Context, args: JSONObject, backend: LinkedInRunner.Backend): String = if (args.optBoolean("browse", false)) browse(ctx, args, backend) else LinkedInRunner.run(ctx) {
        val kw = args.optString("keywords"); val loc = args.optString("location")
        openSearch(ctx, kw, loc)
        val seen = LinkedHashMap<String, Card>()
        for (screen in 0 until 6) {
            LinkedInRunner.checkYield()
            for (c in cards()) seen.putIfAbsent(c.title + "|" + c.company, c)
            if (seen.size >= 40 || !scrollDown()) break
        }
        val arr = JSONArray()
        for (c in seen.values) arr.put(JSONObject().put("title", c.title).put("company", c.company).put("location", c.location).put("experience", c.experience))
        val r = withContext(Dispatchers.IO) { backend.post("/home/agent/linkedin/jobs", JSONObject().put("platform", "naukri").put("keywords", kw).put("location", loc).put("jobs", arr)) }
        "Found ${seen.size} Naukri jobs for “$kw”, ${r.optInt("added")} new"
    }

    /* ---------------- apply ---------------- */
    private val EXTERNAL = Regex("company.{0,3}s? (site|website)|taken to the company|redirect", RegexOption.IGNORE_CASE)
    /** Naukri's "you have used your apply quota for today" notice (not a company name like "... PRIVATE LIMITED"). */
    private val QUOTA = Regex("(daily|today|apply|application)s?.{0,40}\\b(limit|quota)\\b|\\b(limit|quota)\\b.{0,40}(reached|exceeded|over|exhausted|finished)|reached.{0,30}\\b(limit|maximum)\\b|maximum (number of )?(applies|applications)", RegexOption.IGNORE_CASE)
    private val APPLIED = Regex("applied successfully|successfully applied|application (sent|submitted)|you have applied|already applied|^applied$", RegexOption.IGNORE_CASE)

    suspend fun apply(ctx: Context, args: JSONObject, backend: LinkedInRunner.Backend): String {
        lines.clear(); step = "start"
        val jobId = args.optString("jobId")
        val result = try { applyRun(ctx, args, backend) } catch (e: Exception) { "failed: ${e.message}" }
        line(if (result.startsWith("applied") || result.startsWith("ready")) "info" else "warn", "RESULT: $result")
        val arr = JSONArray(); synchronized(lines) { lines.forEach { arr.put(it) } }
        try { withContext(Dispatchers.IO) { backend.post("/home/agent/linkedin/log", JSONObject().put("jobId", jobId).put("lines", arr)) } } catch (e: Exception) { Log.w(TAG, "log not sent: ${e.message}") }
        lines.clear()
        return result
    }

    private suspend fun applyRun(ctx: Context, args: JSONObject, backend: LinkedInRunner.Backend, inRun: Boolean = false): String {
        val block: suspend () -> String = block@{
        val jobId = args.optString("jobId"); val title = args.optString("title"); val company = args.optString("company")
        val submit = args.optBoolean("submit", false)
        suspend fun ev(s: String, note: String) { step = s; line("info", "$s: $note"); try { withContext(Dispatchers.IO) { backend.post("/home/agent/linkedin/event", JSONObject().put("jobId", jobId).put("step", s).put("note", note)) } } catch (e: Exception) { lw("event failed: ${e.message}") } }

        // 1. The job: search its title, then its title + company; its card is the one with this company.
        val alreadyOpen = args.optBoolean("opened", false)   // browse: the job's page is on screen already
        var card: Card? = null
        if (!alreadyOpen) for (q in listOf(args.optString("search").ifBlank { title }, "$title $company")) {
            openSearch(ctx, q, args.optString("location"))
            for (screen in 0 until 6) {
                LinkedInRunner.checkYield()
                card = cards().firstOrNull { it.company.equals(company, true) && it.title.equals(title, true) } ?: cards().firstOrNull { it.company.equals(company, true) && it.title.startsWith(title.take(20), true) }
                if (card != null || !scrollDown()) break
            }
            if (card != null) break
        }
        if (!alreadyOpen) {
        val c = card ?: throw LinkedInRunner.Stop("not_found: The job was not in Naukri's search any more")
        click(c.node) || click(LiScreen.all(c.node).firstOrNull { id(it) == "tvDesignation" })
        }
        if (!LinkedInRunner.waitFor(15_000) { nodes().any { id(it) == "tv_title" || id(it) == "tvApply" } }) throw LinkedInRunner.Stop("failed: The job did not open (screen: ${summary()})")
        delay(1_500)
        val years = byId("tv_years").firstOrNull()?.let { text(it) }.orEmpty()
        ev("opened", "Opened “$title” at $company${if (years.isNotEmpty()) " ($years)" else ""}")
        // The cards do not say the experience a job wants; its page does ("4-8 Yrs"). More than a year above yours: not applied.
        val least = Regex("(\\d+)\\s*-\\s*\\d+\\s*Yrs|(\\d+)\\+?\\s*Yrs", RegexOption.IGNORE_CASE).find(years)?.let { (it.groupValues[1].ifEmpty { it.groupValues[2] }).toIntOrNull() }
        val mine = args.optDouble("myYears", 1.0)
        if (least != null && least > mine + 1) throw LinkedInRunner.Stop("skipped: Asks for $least+ years ($years)")

        // 2. Applied before? Then the button says so.
        fun appliedShown() = nodes().any { it.isVisibleToUser && text(it).equals("Applied", true) }
        var apply = byId("tvApply").firstOrNull()
        if (apply == null && !appliedShown()) { for (i in 0 until 3) { scrollDown(); apply = byId("tvApply").firstOrNull(); if (apply != null || appliedShown()) break } }
        val label = text(apply)
        if (APPLIED.containsMatchIn(label) || (apply == null && appliedShown())) throw LinkedInRunner.Stop("applied_before: Naukri says you already applied")
        if (EXTERNAL.containsMatchIn(label)) {
            // The company's own page: its link is read (Chrome opens, Share, link) and handed to the company-site applier; nothing is applied here.
            // Naukri first asks "You will be taken to the company's website" (Get job on email / Proceed): Proceed opens the page in Chrome.
            val link = apply?.let { LinkedInRunner.companyLink(it, proceed = { nodes().firstOrNull { n -> text(n).equals("Proceed", true) } }) }.orEmpty()
            ev("company_site", if (link.isEmpty()) "The company's link could not be read" else "Read the company's apply link")
            throw LinkedInRunner.Stop("external: " + link.ifEmpty { "Applying is on the company's website" })
        }
        if (apply == null) throw LinkedInRunner.Stop("failed: No Apply button (screen: ${summary()})")
        if (!submit) { ev("ready", "Job read; Apply not pressed (dry run)"); throw LinkedInRunner.Stop("ready: Read “$title” at $company; Apply not pressed (dry run)") }

        // 3. Apply, then whatever Naukri asks.
        ev("applying", "Pressing $label")
        click(apply); delay(4_000)
        var stuck = 0
        var pressAgain = 0
        for (round in 0 until 20) {
            LinkedInRunner.checkYield()
            val all = nodes()
            all.firstOrNull { QUOTA.containsMatchIn(text(it)) && !text(it).contains("limited", true) && text(it).length < 400 }?.let { q ->
                lw("Naukri apply quota notice: ${text(q).take(200)}")
                LiScreen.svc()?.back(); delay(800)
                throw LinkedInRunner.Stop("limit: Naukri apply quota is over (${text(q).take(160)})")
            }
            if (all.any { APPLIED.containsMatchIn(text(it)) } && all.none { (it.className?.toString()?.contains("EditText") == true || it.isEditable) && it.isVisibleToUser }) return@block "applied: Application sent on Naukri"
            // "You will be taken to the company’s website": not an Easy-style apply; leave without pressing Proceed.
            if (all.any { EXTERNAL.containsMatchIn(text(it)) }) {
                // The sheet came up after pressing Apply: Proceed opens the company's page, whose link is read and handed to the company-site applier.
                val go = all.firstOrNull { n -> text(n).equals("Proceed", true) }
                val link = go?.let { LinkedInRunner.companyLink(it) }.orEmpty()
                ev("company_site", if (link.isEmpty()) "The company's link could not be read" else "Read the company's apply link")
                if (link.isEmpty()) LiScreen.svc()?.back()
                throw LinkedInRunner.Stop("external: " + link.ifEmpty { "Naukri sends this one to the company's website" })
            }
            // "Please upload your resume | Upload Resume | I'll do it later": Naukri's nudge after applying.
            val later = all.firstOrNull { Regex("^i.ll do it later$|^later$|^skip$|^not now$|^maybe later$", RegexOption.IGNORE_CASE).matches(text(it)) }
            if (later != null) {
                li("after-apply prompt: ${all.map { text(it) }.filter { it.length > 20 }.take(2).joinToString(" | ").take(200)}")
                click(later); delay(2_000)
                if (appliedShown() || nodes().any { APPLIED.containsMatchIn(text(it)) }) return@block "applied: Application sent on Naukri"
                continue
            }
            // After the application is in, Naukri's chat asks for profile upkeep (a headline of 50+ characters, a resume upload). Those change
            // the Naukri profile, so they are not answered: Back closes the chat ("Are you sure? ... exit" -> YES) and the page says "Applied successfully".
            if (all.any { Regex("write a headline|resume headline|more than 50 characters|update your profile", RegexOption.IGNORE_CASE).containsMatchIn(text(it)) }) {
                li("profile-upkeep chat after applying: leaving it")
                LiScreen.svc()?.back(); delay(1_200)
                if (nodes().none { text(it).equals("Yes", true) }) { LiScreen.svc()?.back(); delay(1_200) }
                nodes().firstOrNull { text(it).equals("Yes", true) && (it.isClickable || true) }?.let { click(it) }
                delay(2_500)
                continue
            }
            // "The recruiter needs some profile information also ... Please upload": the application is held back until the profile is changed. Not done here.
            if (all.any { Regex("recruiter needs some profile information", RegexOption.IGNORE_CASE).containsMatchIn(text(it)) } && later == null) {
                LiScreen.svc()?.back(); delay(1_200)
                nodes().firstOrNull { text(it).equals("Yes", true) }?.let { click(it) }
                delay(1_500)
                throw LinkedInRunner.Stop("skipped: The recruiter wants profile details (resume / headline) that are not changed from here")
            }
            if (chatRound(jobId, backend, round)) stuck = 0
            else {
                delay(2_500); stuck++
                // The same question twice with no answer of ours (nothing in the resume fits it): the chat is left, not guessed.
                // Still on the job page (the Apply press did not open anything): press it again, twice at most, before giving up.
                val again = byId("tvApply").firstOrNull()
                if (stuck >= 2 && again != null && !APPLIED.containsMatchIn(text(again)) && nodes().none { it.className?.toString()?.contains("EditText") == true } && pressAgain < 2) {
                    pressAgain++; stuck = 0
                    // Naukri's button sometimes takes the accessibility click without doing anything (a touch listener): a real finger tap goes first.
                    val b = LiScreen.bounds(again)
                    li("Apply did not open a chat: pressing it again ($pressAgain) with a finger tap · button \"${text(again)}\" at ${b.left},${b.top},${b.right},${b.bottom} enabled=${again.isEnabled} visible=${again.isVisibleToUser} window=${windowRect()}")
                    if (pressAgain == 1) { LiScreen.tap(again) } else { if (!LiScreen.tap(again)) click(again) }
                    delay(4_000); continue
                }
                if (stuck >= (if (nodes().any { text(it).equals("Save", true) }) 2 else if (nodes().none { text(it).isNotEmpty() }) 14 else if (pressAgain >= 2 && byId("tvApply").isNotEmpty()) 3 else 5) && nodes().none { APPLIED.containsMatchIn(text(it)) }) {
                    LiScreen.svc()?.back(); delay(1_200)
                    (nodes().firstOrNull { text(it) == "YES" } ?: nodes().firstOrNull { text(it).equals("Yes", true) && (it.isClickable || clickableAbove(it)) })?.let { click(it) }
                    delay(1_500)
                    throw LinkedInRunner.Stop("skipped: No truthful answer for the recruiter's question (${summary().take(160)})")
                }
            }
        }
        val after = nodes()
        if (after.any { APPLIED.containsMatchIn(text(it)) } || byId("tvApply").any { APPLIED.containsMatchIn(text(it)) }) return@block "applied: Application sent on Naukri"
        throw LinkedInRunner.Stop("failed: Pressed Apply but Naukri did not confirm (screen: ${summary()})")
        }
        return if (inRun) try { block() } catch (e: LinkedInRunner.Stop) { e.result } else LinkedInRunner.run(ctx, block)
    }

    /**
     * One recruiter question in Naukri's apply chat: the newest question text, and its answer box or its option buttons. The answer
     * comes from Stashr (the same model as LinkedIn); nothing known -> the job waits for you in Telegram. -> true when a question
     * was answered.
     */
    /** A Yes / No row in the chat is a text node inside a clickable row: the text itself is not clickable. */
    private fun clickableAbove(n: AccessibilityNodeInfo): Boolean {
        var cur = n.parent; var hops = 0
        while (cur != null && hops < 3) { if (cur.isClickable || cur.isCheckable) return true; cur = cur.parent; hops++ }
        return false
    }

    private suspend fun chatRound(jobId: String, backend: LinkedInRunner.Backend, round: Int): Boolean {
        // The chat sheet's nodes can all report "not visible" (the sheet is a separate window): then every node is used.
        val allNodes = nodes()
        val all = allNodes.filter { it.isVisibleToUser }.ifEmpty { allNodes }
        val box = all.firstOrNull { it.className?.toString()?.contains("EditText") == true || it.isEditable }
        val notAnswer = Regex("^(back|skip.*|close|cancel|send|save|submit|next|hi\\b.*)$", RegexOption.IGNORE_CASE)
        val clickable = all.filter { (it.isClickable || it.isCheckable || clickableAbove(it)) && text(it).isNotEmpty() && text(it).length < 60 && !notAnswer.matches(text(it)) }
            .filter { b -> box == null || LiScreen.bounds(b).top > LiScreen.bounds(all.first()).top }
        // Yes / No rows of Naukri's chat are plain text next to a ring, not flagged clickable: the short lines under the last long message are the options (tapped by position).
        val lastLong = all.filter { it.className?.toString() == "android.widget.TextView" && text(it).length >= 40 }.maxOfOrNull { LiScreen.bounds(it).bottom }
        val buttons = if (box == null && clickable.isEmpty() && lastLong != null)
            all.filter { text(it).isNotEmpty() && text(it).length in 1..40 && LiScreen.bounds(it).top > lastLong && !notAnswer.matches(text(it)) && !text(it).endsWith("?") }.sortedBy { LiScreen.bounds(it).top }
        else clickable
        val bottom = (box ?: buttons.firstOrNull())?.let { LiScreen.bounds(it).top } ?: run {
            lw("chat: no answer box or buttons. Nodes: " + all.filter { text(it).isNotEmpty() || LiScreen.desc(it).isNotEmpty() }.take(30).joinToString(" ; ") {
                (it.className?.toString()?.substringAfterLast('.') ?: "") + "|c" + (if (it.isClickable) 1 else 0) + "k" + (if (it.isCheckable) 1 else 0) + "|" + text(it).take(40) + "|" + LiScreen.desc(it).take(30) })
            return false
        }
        val question0 = all.filter { it.className?.toString() == "android.widget.TextView" && text(it).length > 8 && text(it).endsWith("?") || (text(it).length > 15 && LiScreen.bounds(it).bottom <= bottom) }
            .filter { LiScreen.bounds(it).bottom <= bottom && it !in buttons && !Regex("^(skip|save|send|back|close|cancel|type here).*", RegexOption.IGNORE_CASE).matches(text(it).trim()) }.maxByOrNull { LiScreen.bounds(it).bottom }?.let { text(it) }.orEmpty()
        var question = question0
        // The question bubble can be scrolled out of the tree while its list shows: a list of education levels is "What is your highest level of education?".
        if (question.isEmpty() && box == null && buttons.any { Regex("bachelor|master|b\\. ?tech|high school|doctorate", RegexOption.IGNORE_CASE).containsMatchIn(text(it)) }) question = "What is your highest level of education?"
        if (question.isEmpty()) { lw("chat: no question found (screen: ${summary()})"); return false }
        val kind = if (box != null) (if (Regex("year|month|days|ctc|salary|lpa|lakh|percent|cgpa|number", RegexOption.IGNORE_CASE).containsMatchIn(question)) "number" else "text") else if (Regex("select all|all that apply|one or more|multiple", RegexOption.IGNORE_CASE).containsMatchIn(question)) "multi" else "choice"
        val options = if (box == null) buttons.map { text(it) }.distinct().take(12) else emptyList()
        if (box == null && options.isEmpty()) { lw("chat: no answer options found for “$question” (screen: ${summary()})"); return false }
        val field = JSONObject().put("label", question).put("kind", kind).put("options", JSONArray(options)).put("required", true).put("value", "")
        li("question ${round + 1}: $question ${if (options.isNotEmpty()) options.toString() else "($kind)"}")
        com.tanush.stashr.hub.core.TabletLock.holdForm()
                val r = withContext(Dispatchers.IO) { backend.post("/home/agent/linkedin/answers", JSONObject().put("jobId", jobId).put("page", "chat ${round + 1}").put("fields", JSONArray().put(field)).put("waitMs", LinkedInRunner.ANSWER_WAIT_MS)) }
        val missing = r.optJSONArray("missing")
        if (missing != null && missing.length() > 0) throw LinkedInRunner.Stop("needs_answer: ${missing.optString(0).take(160)}")
        val answer = r.optJSONArray("answers")?.optJSONObject(0)?.optString("answer").orEmpty()
        if (answer.isEmpty()) {
            // An optional question ("Skip this question") with no answer of ours is skipped.
            val skip = nodes().firstOrNull { text(it).startsWith("Skip this question", true) }
            if (skip != null && (click(skip) || true)) { li("skipped an optional question: $question"); delay(1_800); return true }
            return false
        }
        if (box != null) {
            val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, answer) }
            box.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            box.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args); delay(700)
            val send = nodes().firstOrNull { (Regex("^(send|save|submit|next)$", RegexOption.IGNORE_CASE).matches(text(it)) || Regex("send", RegexOption.IGNORE_CASE).containsMatchIn(LiScreen.desc(it))) }
            if (send == null || !click(send)) { lw("no send button after typing"); return false }
        } else {
            if (kind == "multi") {
                // Check boxes: every option named in the answer ("Python; SQL") is ticked.
                for (w in answer.split(";").map { it.trim() }.filter { it.isNotEmpty() }) {
                    val cb = nodes().firstOrNull { text(it).equals(w, true) && !it.isChecked } ?: continue
                    if (!click(cb)) LiScreen.tap(cb)
                    delay(700)
                }
                nodes().firstOrNull { Regex("^(save|submit|next|send|done|continue)$", RegexOption.IGNORE_CASE).matches(text(it)) }?.let { click(it) }
                li("answered: $answer")
                delay(2_200 + (Math.random() * 900).toLong())
                return true
            }
            val b = buttons.firstOrNull { text(it).equals(answer, true) } ?: buttons.firstOrNull { text(it).startsWith(answer, true) } ?: run { lw("option “$answer” not on screen"); return false }
            if (!click(b)) LiScreen.tap(b)
            delay(800)
            // The chat keeps a choice until it is saved: "Save" / "Submit" / "Next" / "Send".
            nodes().firstOrNull { Regex("^(save|submit|next|send|done|continue)$", RegexOption.IGNORE_CASE).matches(text(it)) }?.let { click(it) }
        }
        li("answered: $answer")
        delay(2_200 + (Math.random() * 900).toLong())
        return true
    }
}
