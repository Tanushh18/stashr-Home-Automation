package com.tanush.stashr.hub.linkedin

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.PowerManager
import android.util.Log
import android.view.accessibility.AccessibilityNodeInfo
import com.tanush.stashr.hub.core.ScreenGuard
import com.tanush.stashr.hub.core.TabletLock
import com.tanush.stashr.hub.whatsapp.AccessibilityHeal
import com.tanush.stashr.hub.whatsapp.WaLeadSender
import com.tanush.stashr.hub.whatsapp.WhatsAppSender
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * LinkedIn on the tablet, for Stashr (server: utils/linkedin.js). Two commands:
 *  - search: opens LinkedIn's job search (Easy Apply only, newest first), reads the job cards and sends them to Stashr;
 *  - apply: finds one job again, opens Easy Apply and fills it page by page with the answers Stashr gives. A question Stashr cannot
 *    answer closes the form (Discard, nothing sent) and Stashr asks you in Telegram. With submit = false it stops before Submit.
 * WhatsApp has priority (TabletLock): when a message wants the screen, the form is discarded and the job goes back in line.
 * The answer to the command starts with what happened: applied / ready / needs_answer / yield / external / not_found / applied_before.
 */
object LinkedInRunner {
    private const val TAG = "StashrLinkedIn"

    /* The run's own log: every line goes to logcat and to Stashr at the end of the run (kept 60 days for improving the runner). */
    private val runLines = java.util.Collections.synchronizedList(ArrayList<JSONObject>())
    private var runStep = ""
    private fun line(level: String, msg: String) { if (runLines.size < 400) runLines.add(JSONObject().put("at", System.currentTimeMillis()).put("level", level).put("step", runStep).put("msg", msg.take(1500))) }
    private fun li(msg: String) { Log.i(TAG, msg); line("info", msg) }
    private fun lw(msg: String) { Log.w(TAG, msg); line("warn", msg) }
    private suspend fun sendLog(backend: Backend, jobId: String, result: String) {
        line(if (result.startsWith("applied") || result.startsWith("ready")) "info" else "warn", "RESULT: $result")
        val arr = JSONArray(); synchronized(runLines) { runLines.forEach { arr.put(it) } }
        try { withContext(Dispatchers.IO) { backend.post("/home/agent/linkedin/log", JSONObject().put("jobId", jobId).put("lines", arr)) } } catch (e: Exception) { Log.w(TAG, "log not sent: ${e.message}") }
        runLines.clear()
    }
    private const val RUN_MS = 17 * 60_000L
    const val ANSWER_WAIT_MS = 270_000          // the form stays open this long for the models

    /** Where the runner reports. The app's own server normally; the adb test receiver can point it at a test server. */
    interface Backend { fun post(path: String, body: JSONObject): JSONObject }

    internal class Yield : Exception("yield")
    /** Card titles carry extras the saved title has not ("(Verified job)", "with verification"); companies differ in "Pvt Ltd" & co. */
    private fun plain(x: String) = x.lowercase().replace(Regex("\\((verified job|verified)\\)|with verification|verified job"), "").replace(Regex("[^a-z0-9]+"), " ").trim()
    private fun corp(x: String) = plain(x).replace(Regex("\\b(private|pvt|limited|ltd|inc|llc|llp|technologies|technology|solutions|india|the)\\b"), "").replace(Regex("\\s+"), " ").trim()
    internal fun sameJob(a: String, b: String) = plain(a) == plain(b)
    internal fun sameCompany(a: String, b: String) = corp(a) == corp(b) || (corp(a).length >= 4 && corp(b).length >= 4 && (corp(a).startsWith(corp(b)) || corp(b).startsWith(corp(a))))
    /** LinkedIn's "You reached today's Easy Apply limit" sheet: not this job's fault. */
    private val DAILY_LIMIT = Regex("(reached|hit) (today.s|your daily|the daily) Easy Apply limit", RegexOption.IGNORE_CASE)
    internal class Stop(val result: String) : Exception(result)

    /**
     * Easy Apply without a queue: search one role, open each opening, send its title, company and description to Stashr, and apply at once
     * to those that match. Stops before the run's time is up; the next run carries on (Stashr skips what was already handled).
     */
    private suspend fun browse(ctx: Context, args: JSONObject, backend: Backend): String = run(ctx) {
        val keywords = args.optString("keywords").trim()
        val location = args.optString("location").trim()
        val window = args.optString("window").let { if (it == "day" || it == "week") it else "" }
        val submit = args.optBoolean("submit", false)
        val started = System.currentTimeMillis()
        val easyOnly = args.optBoolean("easyOnly", true)
        openSearch(ctx, keywords, location, window, easyOnly)
        val seen = HashSet<String>()
        var opened = 0; var applied = 0; var still = 0
        fun key(c: LiScreen.Card) = c.title + "|" + c.company
        fun texts() = LiScreen.everything().filter { it.isVisibleToUser }.map { LiScreen.txt(it) }.filter { it.isNotEmpty() }
        // A new job is not started in the last minutes: a form takes up to two, and the run has RUN_MS in all.
        while (System.currentTimeMillis() - started < RUN_MS - 3 * 60_000L && applied < 1 && opened < 20) {
            checkYield()
            val card = LiScreen.cards().firstOrNull { key(it) !in seen }
            if (card == null) {
                if (++still > 2) break
                LiScreen.scrollDown(); delay(1_800); continue
            }
            still = 0
            seen.add(key(card))
            if (easyOnly && !card.easyApply && !LiScreen.cards().any { it.easyApply }) continue
            if (!LiScreen.press(card.titleNode)) { lw("browse: card press failed: ${card.title}"); continue }
            delay(3_000)
            opened++
            val jd = LinkedHashSet<String>(texts())
            LiScreen.scrollDown(); delay(1_200)
            jd.addAll(texts())
            val verdict = withContext(Dispatchers.IO) { backend.post("/home/agent/linkedin/consider", JSONObject().put("title", card.title).put("company", card.company)
                .put("location", card.location).put("keywords", keywords).put("submit", submit).put("easy", easyOnly || card.easyApply).put("description", jd.joinToString("\n").take(12_000))) }
            val site = if (easyOnly) null else LiScreen.byDesc(Regex("Apply on company website"), LiScreen.everything())
            if (verdict.optBoolean("apply") && site != null) {
                // No Easy Apply: the company's link goes to Stashr, which fills that site's form next.
                val link = companyLink(site)
                withContext(Dispatchers.IO) { backend.post("/home/agent/linkedin/outcome", JSONObject().put("jobId", verdict.optString("jobId"))
                    .put("message", "external: " + link.ifEmpty { "Applying is on the company's website" }).put("submit", submit)) }
                if (link.isNotEmpty()) break
                openSearch(ctx, keywords, location, window, easyOnly)
            } else if (verdict.optBoolean("apply")) {
                LiScreen.scrollToTop(); delay(800)
                val jobId = verdict.optString("jobId")
                runLines.clear(); runStep = "start"
                val one = JSONObject().put("jobId", jobId).put("title", card.title).put("company", card.company).put("submit", submit).put("opened", true).put("url", "-")
                val result = applyRun(ctx, one, backend, inRun = true)
                TabletLock.formDone()
                sendLog(backend, jobId, result)
                withContext(Dispatchers.IO) { backend.post("/home/agent/linkedin/outcome", JSONObject().put("jobId", jobId).put("message", result).put("submit", submit)) }
                if (result.startsWith("applied") || result.startsWith("ready")) { applied++; break }   // one application a run: Stashr picks the pause before the next
                if (result.startsWith("limit")) break
                delay(2_000)
            } else {
                li("browse: ${card.title} @ ${card.company}: ${verdict.optString("why")}")
                if (verdict.optBoolean("stop")) break
            }
            // Back to the results; when they do not come back, the search is opened again.
            if (LiScreen.cards().isEmpty()) { LiScreen.svc()?.back(); delay(1_500) }
            if (LiScreen.cards().isEmpty()) openSearch(ctx, keywords, location, window, easyOnly)
        }
        sendLog(backend, "", "browse $keywords: opened $opened, applied $applied")
        "Browsed “$keywords”: opened $opened, ${if (submit) "applied" else "filled (not submitted)"} $applied"
    }

    suspend fun search(ctx: Context, args: JSONObject, backend: Backend): String = if (args.optBoolean("browse", false)) browse(ctx, args, backend) else run(ctx) {
        val keywords = args.optString("keywords").trim()
        val location = args.optString("location").trim()
        // "day": posted in the last 24 hours (newest first); "week": the last 7 days. The server picks it per search.
        val window = args.optString("window").let { if (it == "day" || it == "week") it else "" }
        // A company-site search leaves the Easy Apply filter off, so jobs that apply on the company's own pages are listed too.
        val companySite = args.optBoolean("companySite", false)
        // A search that does not open is tried once more from a fresh start (LinkedIn sometimes lands on its feed or a stale tab).
        try { openSearch(ctx, keywords, location, window, !companySite) } catch (e: Stop) {
            li("search did not open, trying again: ${e.result}")
            LiScreen.svc()?.back(); delay(1_500)
            openSearch(ctx, keywords, location, window, !companySite)
        }
        val found = LinkedHashMap<String, LiScreen.Card>()
        var still = 0
        // Each job's own link (⋮ → Share), taken while its card is on screen: after scrolling on, the upper cards are gone.
        // At most 30 jobs and 4 minutes of link work per search; a job whose link is not found is sent without one.
        val links = HashMap<String, String>()
        val linkSeen = HashSet<String>()
        val tried = HashSet<String>()
        var linkMs = 0L
        suspend fun linkVisible() {
            while (tried.size < 30 && linkMs < 240_000) {
                checkYield()
                val card = LiScreen.cards().firstOrNull { it.title + "|" + it.company !in tried } ?: return
                val k = card.title + "|" + card.company
                tried.add(k); found.putIfAbsent(k, card)
                val t = System.currentTimeMillis()
                if (!LiScreen.press(card.titleNode)) lw("link: card press failed: ${card.title}")
                delay(2_500)
                captureLink(ctx, found[k]?.title.orEmpty())?.let { u ->
                    if (linkSeen.add(u)) links[k] = u else lw("link: same URL as another job, dropped: ${found[k]?.title}")
                }
                LiScreen.svc()?.back(); delay(1_800)
                if (LiScreen.cards().isEmpty()) { LiScreen.svc()?.back(); delay(1_500) }
                linkMs += System.currentTimeMillis() - t
            }
        }
        for (round in 0 until 16) {
            checkYield()
            val before = found.size
            LiScreen.cards().forEach { found.putIfAbsent(it.title + "|" + it.company, it) }
            linkVisible()
            if (found.size >= 50) break
            // The end of the list: two scrolls in a row that show no new card.
            still = if (found.size == before && round > 0) still + 1 else 0
            if (still >= 2) break
            if (!LiScreen.scrollDown()) { delay(800); if (!LiScreen.scrollDown()) still++ }
            delay(1_600)
        }
        if (found.isEmpty()) {
            // Nothing read: LinkedIn's "no results" page, its error page, or a list that had not drawn yet. Looked at once more, and the
            // screen is reported, so a run of empty searches can be told apart (one hour on 10 Dec read nothing for any role).
            delay(3_000)
            LiScreen.cards().forEach { found.putIfAbsent(it.title + "|" + it.company, it) }
            if (found.isEmpty()) { runLines.clear(); lw("search “$keywords” read no cards; screen: ${LiScreen.summary(14)}"); sendLog(backend, "", "search read no cards") }
        }
        if (tried.isNotEmpty()) { li("links: ${links.size} of ${tried.size} jobs"); sendLog(backend, "", "search links ${links.size}/${tried.size}") }
        val list = JSONArray()
        for ((k, c) in found) list.put(JSONObject().put("url", links[k] ?: "").put("title", c.title).put("company", c.company).put("location", c.location).put("posted", c.posted).put("experience", c.experience).put("easyApply", c.easyApply))
        val r = withContext(Dispatchers.IO) { backend.post("/home/agent/linkedin/jobs", JSONObject().put("keywords", keywords).put("location", location).put("window", window).put("companySite", companySite).put("jobs", list)) }
        "Found ${found.size} jobs for “$keywords”${if (window == "week") " (past week)" else if (window == "day") " (last 24 h)" else ""}, ${r.optInt("added")} new"
    }

    suspend fun apply(ctx: Context, args: JSONObject, backend: Backend): String {
        runLines.clear(); runStep = "start"
        val result = applyRun(ctx, args, backend)
        sendLog(backend, args.optString("jobId"), result)
        return result
    }

    private suspend fun applyRun(ctx: Context, args: JSONObject, backend: Backend, inRun: Boolean = false): String {
        val steps: suspend () -> String = steps@{
        val jobId = args.optString("jobId")
        val title = args.optString("title"); val company = args.optString("company")
        val submit = args.optBoolean("submit", false)
        val easyOnly = !args.optBoolean("companySite", false)
        forceRequired.clear()
        suspend fun ev(step: String, note: String) { runStep = step; line("info", "$step: $note"); try { withContext(Dispatchers.IO) { backend.post("/home/agent/linkedin/event", JSONObject().put("jobId", jobId).put("step", step).put("note", note)) } } catch (e: Exception) { lw("event failed: ${e.message}") } }
        try {
            // 1. Find the job again: search its title (and then title + company), then the card with this company.
            var card: LiScreen.Card? = null
            val already = args.optBoolean("opened", false)   // browse: the job is on screen already
            // The job's own page first: a search often no longer lists it a few hours later (54 "not found" in one night, 16 Dec 2026).
            val direct = already || openJobPage(ctx, args.optString("url"), title, company)
            if (!direct) for (q in listOf(args.optString("search").ifEmpty { title }, "$title $company")) {
                openSearch(ctx, q, args.optString("location"), easyOnly = easyOnly)
                for (round in 0 until 6) {
                    checkYield()
                    card = LiScreen.cards().firstOrNull { sameJob(it.title, title) && sameCompany(it.company, company) }
                    if (card != null) break
                    LiScreen.scrollDown(); delay(1_500)
                }
                if (card != null) break
            }
            if (!direct && card == null) {
                // Last try: the company's own name with the title, without the Easy Apply filter's sort (older postings).
                openSearch(ctx, "$company $title", "", easyOnly = easyOnly)
                for (round in 0 until 6) {
                    card = LiScreen.cards().firstOrNull { sameJob(it.title, title) && sameCompany(it.company, company) }
                    if (card != null) break
                    LiScreen.scrollDown(); delay(1_500)
                }
            }
            if (!direct) {
                if (card == null) throw Stop("not_found: The job was not in LinkedIn's search any more")
                LiScreen.press(card.titleNode); delay(3_000)
            }
            ev("opened", "Opened “$title” at $company")
            // The job's own link, from its ⋮ menu → Share → Copy link. Only looked for once per job; nothing is applied here.
            if (args.optString("url").isEmpty()) captureLink(ctx)?.let { ev("link", it) }

            // 2. The job's sheet: Easy Apply, already applied, or the company's own website.
            val start = System.currentTimeMillis()
            var easy: AccessibilityNodeInfo? = null
            while (System.currentTimeMillis() - start < 15_000) {
                checkYield()
                val nodes = LiScreen.everything()
                easy = LiScreen.byDesc(Regex("Easy Apply to this job"), nodes)
                if (easy != null) break
                val site = LiScreen.byDesc(Regex("Apply on company website"), nodes)
                if (site != null) {
                    val link = companyLink(site)
                    ev("company_site", if (link.isEmpty()) "The company's link could not be read" else "Read the company's apply link")
                    throw Stop("external: " + link.ifEmpty { "Applying is on the company's website (not Easy Apply)" })
                }
                // No apply button at all: the sheet says "Applied 3 days ago" / "Application submitted" when you applied before.
                if (System.currentTimeMillis() - start > 5_000 && nodes.any { APPLIED_BEFORE.matches(LiScreen.txt(it)) || APPLIED_BEFORE.matches(LiScreen.desc(it)) }) throw Stop("applied_before: LinkedIn says you already applied")
                delay(700)
            }
            if (easy == null) throw Stop("failed: No Easy Apply button (screen: ${LiScreen.summary()})")
            LiScreen.press(easy); delay(3_000)
            // Some jobs first show a "Job search safety reminder" sheet: "Continue applying" opens the form.
            if (LiScreen.anyText(Regex("Job search safety reminder", RegexOption.IGNORE_CASE))) {
                LiScreen.everything().firstOrNull { LiScreen.txt(it).equals("Continue applying", true) }?.let { LiScreen.press(it); delay(2_500); ev("safety_reminder", "Passed LinkedIn's safety reminder (Continue applying)") }
            }
            ev("easy_apply", "Easy Apply form opened")

            // 3. Page by page.
            var lastPage = ""; var samePage = 0; var retriedOn = ""
            for (step in 0 until 14) {
                checkYield()
                if (!waitFor(10_000) { LiScreen.formOpen() || LiScreen.anyText(LiScreen.SENT) }) {
                    if (LiScreen.anyText(DAILY_LIMIT)) throw Stop("limit: LinkedIn's daily Easy Apply limit is reached")
                    throw Stop("failed: The form closed by itself (screen: ${LiScreen.summary()})")
                }
                if (LiScreen.anyText(LiScreen.SENT) && !LiScreen.formOpen()) return@steps "applied: Application sent"
                val page = LiScreen.formPage().ifEmpty { "page ${step + 1}" }
                if (page == lastPage) { if (++samePage >= 2) throw Stop("failed: Stuck on $page: ${LiScreen.formError().ifEmpty { LiScreen.summary() }}") } else samePage = 0
                lastPage = page

                // Every question on the page: read top to bottom first, then one request to Stashr, then fill each one.
                val all = readPage()
                if (all.isNotEmpty()) fillFields(all, jobId, page, backend)

                val (label, button) = LiScreen.primaryButton() ?: throw Stop("failed: No Next button on $page")
                if (LiScreen.SUBMIT.matches(label)) {
                    if (!submit) { ev("ready", "Every page filled; stopped before Submit (dry run)"); throw Stop("ready: Filled every page of “$title”; not submitted (dry run)") }
                    // Follow the company is ticked by default on the review page; leave LinkedIn's default.
                    ev("submitting", "Pressing Submit application")
                    LiScreen.press(button)
                    if (waitFor(15_000) { LiScreen.anyText(LiScreen.SENT) || !LiScreen.formOpen() }) {
                        delay(1_500)
                        LiScreen.everything().firstOrNull { LiScreen.txt(it).equals("Done", true) || LiScreen.desc(it).equals("Dismiss", true) }?.let { LiScreen.press(it) }
                        return@steps "applied: Application sent ($page)"
                    }
                    throw Stop("failed: Pressed Submit but LinkedIn did not confirm")
                }
                ev("next", "$page filled, pressing $label")
                LiScreen.press(button); delay(2_200)
                val err = LiScreen.formError()
                if (err.isNotEmpty() && LiScreen.formPage() == page) {
                    // "This field is required" on a box LinkedIn did not star: once per page, the empty boxes are sent again as
                    // required, so Stashr answers them or asks you (the job waits) instead of failing.
                    // "Invalid input" / "Enter a valid ..." on a page with an empty box is the same thing: a number box LinkedIn did not
                    // star but will not accept empty (31 of the failed jobs ended this way).
                    if (Regex("required|invalid input|enter a (valid|whole|decimal)|please enter", RegexOption.IGNORE_CASE).containsMatchIn(err) && retriedOn != page) {
                        val empty = readPage().filter { it.value.isEmpty() && it.kind != "check" }
                        if (empty.isNotEmpty()) {
                            retriedOn = page
                            forceRequired.addAll(empty.map { it.label })
                            lw("“$err” on $page: asking again for ${empty.joinToString { it.label.take(40) }}")
                            samePage = 0; lastPage = ""
                            continue
                        }
                    }
                    val state = LiScreen.fields().joinToString("; ") { "${it.label.take(40)}=${it.value.ifEmpty { "∅" }}" }
                    lw("form error on $page: $err | $state")
                    throw Stop("failed: The form says “$err” on $page ($state)".take(190))
                }
            }
            throw Stop("failed: Too many pages")
        } catch (e: NeedsAnswer) {
            if (!args.optBoolean("keepOpen", false)) discardForm()
            ev("needs_answer", e.message ?: ""); "needs_answer: ${e.message}"
        } catch (e: Stop) {
            if (!e.result.startsWith("applied") && !args.optBoolean("keepOpen", false)) discardForm()   // keepOpen: adb debugging only
            e.result
        }
        }
        return if (inRun) steps() else run(ctx) { steps() }
    }

    private class NeedsAnswer(msg: String) : Exception(msg)
    /** Boxes the form said are required although LinkedIn did not star them (this run). */
    private val forceRequired = HashSet<String>()
    private val APPLIED_BEFORE = Regex("Applied (\\d+ \\w+ ago|on .+|today|yesterday|just now)|Application (submitted|sent)( .*)?", RegexOption.IGNORE_CASE)

    /** Every question of the current page, scrolling down (a long page is a lazy list) and back to the top. Options seen on different scrolls are merged. */
    private suspend fun readPage(): List<LiScreen.Field> {
        LiScreen.scrollToTop()
        val map = LinkedHashMap<String, LiScreen.Field>()
        for (pass in 0 until 8) {
            checkYield()
            var grew = false
            for (f in LiScreen.fields()) {
                val old = map[f.label]
                if (old == null) {
                    map[f.label] = if (f.kind == "select" && f.options.isEmpty()) LiScreen.Field(f.label, f.kind, readDropdown(f.node, Regex("universit|school|college|institut|degree|field of study|qualification", RegexOption.IGNORE_CASE).containsMatchIn(f.label)), f.required, f.value, f.node) else f
                    grew = true
                } else if (f.options.any { it !in old.options }) {
                    map[f.label] = LiScreen.Field(old.label, old.kind, (old.options + f.options).distinct(), old.required, old.value.ifEmpty { f.value }, old.node)
                    grew = true
                }
            }
            if (!grew && pass > 0) break
            if (!LiScreen.scrollDownChecked()) break
            delay(900)
        }
        li("page read: " + map.values.joinToString(" | ") { "${it.kind}:${it.label.take(40)}=${it.value}${if (it.options.isNotEmpty()) it.options.toString() else ""}" })
        return map.values.toList()
    }

    /** Finds a question on screen again (scrolling down from the top), with the option it needs visible. */
    private suspend fun locate(label: String, option: String?): LiScreen.Field? {
        LiScreen.scrollToTop()
        for (i in 0 until 8) {
            val now = LiScreen.fields()
            val f = now.firstOrNull { it.label == label } ?: now.firstOrNull { LiScreen.sameLabel(it.label, label) }
            if (f != null && (option == null || f.optionNodes.keys.any { it.equals(option, true) })) return f
            if (!LiScreen.scrollDownChecked()) break
            delay(800)
        }
        return null
    }

    /** Asks Stashr for this page's answers and puts them in. Throws NeedsAnswer when Stashr does not know one. */
    private suspend fun fillFields(fields: List<LiScreen.Field>, jobId: String, page: String, backend: Backend) {
        val arr = JSONArray()
        for (f in fields) arr.put(JSONObject().put("label", f.label).put("kind", f.kind).put("options", JSONArray(f.options)).put("required", f.required || f.label in forceRequired).put("value", f.value))
        TabletLock.holdForm()
        val r = withContext(Dispatchers.IO) { backend.post("/home/agent/linkedin/answers", JSONObject().put("jobId", jobId).put("page", page).put("fields", arr).put("waitMs", ANSWER_WAIT_MS)) }
        val missing = r.optJSONArray("missing")
        if (missing != null && missing.length() > 0) throw NeedsAnswer((0 until missing.length()).joinToString("; ") { missing.getString(it) }.take(180))
        val answers = r.optJSONArray("answers") ?: JSONArray()
        // A link or number the form shows its own way still counts ("linkedin.com/in/x" for "https://www.linkedin.com/in/x/", "3,00,000" for "300000").
        // A dropdown's value may be read off the screen (LinkedIn 4.1.1283): a misread character or two still counts.
        fun loose(x: String) = x.trim().lowercase().removePrefix("https://").removePrefix("http://").removePrefix("www.").trimEnd('/').replace(Regex("[\\s,]"), "")
            // Read off the screen, a zero comes back as the letter O ("0 month" read as "O month").
            .replace(Regex("(?<![a-z])o(?![a-z])"), "0")
        fun done(f: LiScreen.Field, answer: String, v: String) = v.equals(answer, true) || (v.isNotEmpty() && loose(v) == loose(answer)) ||
            (f.kind == "select" && (v.contains(answer, true) || LiScreen.nearlySame(v, answer))) ||
            (f.kind == "multi" && answer.split(";").map { it.trim() }.filter { it.isNotEmpty() }.all { a -> v.split(",").any { it.trim().equals(a, true) } }) ||
            (f.kind == "check" && v.isNotEmpty() && Regex("^(yes|true|agree)$", RegexOption.IGNORE_CASE).matches(answer))
        val want = ArrayList<Pair<LiScreen.Field, String>>()
        for (k in 0 until answers.length()) {
            val a = answers.getJSONObject(k)
            val f = fields.getOrNull(a.optInt("i", -1)) ?: continue
            val answer = a.optString("answer")
            if (answer.isNotEmpty() && !done(f, answer, f.value)) want.add(Pair(f, answer))
        }
        // Like a person: from the top, answer each question as it comes into view, check it right there, then scroll on a little.
        // One pass down the page (a second only for what did not stick), never back to the top for every question.
        var todo: MutableList<Pair<LiScreen.Field, String>> = want.toMutableList()
        // Which questions were ever found on screen again, and what the screen showed instead (a box whose label is read differently
        // the second time, e.g. off the screenshot, is silently skipped otherwise).
        val matched = HashSet<String>(); var lastShown = emptyList<String>()
        for (pass in 0 until 2) {
            if (todo.isEmpty()) break
            if (pass > 0) lw("second pass: ${todo.size} left, screen now: ${LiScreen.summary(10)}")
            if (LiScreen.savePromptShown()) { lw("the Save prompt came up over the form: Back closes it"); LiScreen.closeSavePrompt() }
            LiScreen.scrollToTop()
            if (LiScreen.savePromptShown()) { lw("the Save prompt came up while going to the top: Back closes it"); LiScreen.closeSavePrompt() }
            for (screen in 0 until 14) {
                checkYield()
                if (LiScreen.savePromptShown()) { lw("the Save prompt came up on screen $screen: Back closes it"); LiScreen.closeSavePrompt() }
                val visible = LiScreen.fields()
                lastShown = visible.map { "${it.kind}:${it.label.take(40)}" }
                if (todo.isNotEmpty() && todo.none { t -> visible.any { it.label == t.first.label || LiScreen.sameLabel(it.label, t.first.label) } }) lw("pass $pass screen $screen: still to fill ${todo.size}, on screen: ${lastShown.joinToString(" | ").take(220)}")
                for ((f, answer) in todo.toList()) {
                    val here = visible.firstOrNull { it.label == f.label } ?: visible.firstOrNull { LiScreen.sameLabel(it.label, f.label) } ?: continue
                    matched.add(f.label)
                    tappedExact = false
                    setField(f, answer, page, here)
                    delay(humanPause())
                    val now = LiScreen.fields().let { v -> v.firstOrNull { it.label == f.label } ?: v.firstOrNull { LiScreen.sameLabel(it.label, f.label) } }
                    // A dropdown whose box does not show the chosen value back (it reads as the question itself): the tap on the exact option counts.
                    if (now == null || done(f, answer, now.value) || (f.kind == "select" && tappedExact && now.value.isBlank())) todo.remove(Pair(f, answer))
                    else lw("did not stick: ${f.label.take(40)}→$answer (now “${now.value}”)" + if (f.kind == "select") " | ${LiScreen.describe(now.node)}" else "")
                }
                if (todo.isEmpty() || !LiScreen.scrollDownChecked()) break
                if (LiScreen.savePromptShown()) { lw("the Save prompt came up after scrolling: Back closes it"); LiScreen.closeSavePrompt() }
                delay(humanPause())
            }
        }
        // LinkedIn's email list always holds one of your account's addresses already: not reading it back is no reason to give up.
        todo.removeAll { it.first.kind == "select" && it.first.label.startsWith("Email", true) }
        if (todo.isNotEmpty()) {
            if (lastShown.isEmpty()) lw("the form was not on screen at the end: ${LiScreen.summary()}")
            for ((f, _) in todo) lw(if (f.label in matched) "could not fill “${f.label.take(60)}” (${f.kind}): found on screen but the answer did not stick" else "could not fill “${f.label.take(60)}” (${f.kind}): never found on screen again; the last screen showed: ${lastShown.joinToString(" | ")}")
            throw Stop("failed: Could not fill ${todo.joinToString("; ") { "“${it.first.label.take(50)}”" }} on $page".take(190))
        }
    }

    private val SUGGESTS = Regex("location|city|school|university|college|company|employer|skill|title|degree|country", RegexOption.IGNORE_CASE)

    /** A short, uneven pause between steps, the way a person moves through a form. */
    private fun humanPause(): Long = 400L + (Math.random() * 800).toLong()

    /** Puts one answer into one question (found again on screen first). */
    /** The last dropdown answer was tapped in the list exactly as asked (the box itself may not show the value back). */
    @Volatile private var tappedExact = false
    private suspend fun setField(f: LiScreen.Field, answer: String, page: String, onScreen: LiScreen.Field? = null) {
        val fresh = onScreen ?: locate(f.label, if (f.kind == "choice") answer else null)
            ?: throw Stop("failed: Could not find “${f.label.take(60)}” on $page again")
        when (fresh.kind) {
            "text", "number" -> {
                // Never a screen tap here: the keyboard could be where the field was. The keyboard is hidden for the whole run.
                val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, answer) }
                fresh.node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN.id)
                delay(400)
                val again = LiScreen.fields()
                val node = (again.firstOrNull { it.label == f.label } ?: again.firstOrNull { LiScreen.sameLabel(it.label, f.label) })?.node ?: fresh.node
                node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
                delay(300)
                if (!node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) { delay(500); node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args) }
                delay(900)
                node.refresh()
                li("set “${f.label.take(50)}” to “$answer”: now “${LiScreen.txt(node)}”")
                // Only boxes that suggest as you type: after "1" this pressed any text starting with 1 and left the form.
                if (SUGGESTS.containsMatchIn(f.label)) pickSuggestion(answer)
            }
            "choice", "check" -> {
                // Find the row, bring it on screen, find it again (the list moved, the old node can be stale), click, and make sure it is
                // selected; the second and third tries are a real finger tap on where the row is now.
                // A lone check box ("Please check this box") answered Yes is its only row.
                fun rowOf(g: LiScreen.Field?) = g?.optionNodes?.entries?.firstOrNull { it.key.equals(answer, true) }?.value
                    ?: if (f.kind == "check" && Regex("^(yes|true|agree)$", RegexOption.IGNORE_CASE).matches(answer)) g?.optionNodes?.values?.firstOrNull() else null
                var ok = false
                var g: LiScreen.Field? = fresh
                for (attempt in 0 until 3) {
                    val row = rowOf(g) ?: break
                    if (row.isChecked) { ok = true; break }
                    row.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN.id)
                    delay(400)
                    val now = rowOf(LiScreen.fields().firstOrNull { it.label == f.label }) ?: row
                    if (attempt == 0) { if (!now.performAction(AccessibilityNodeInfo.ACTION_CLICK)) LiScreen.tap(now) } else LiScreen.tap(now)
                    delay(700)
                    g = LiScreen.fields().firstOrNull { it.label == f.label } ?: locate(f.label, answer)
                    if (rowOf(g)?.isChecked == true) { ok = true; break }
                }
                li("chose “$answer” for “${f.label.take(50)}”: ${if (ok) "selected" else "NOT selected"}")
            }
            "select" -> {
                // Long lists (countries) show a few options at a time: the open list is scrolled until the answer shows.
                LiScreen.press(fresh.node); delay(1_200)
                fun find() = LiScreen.everything().firstOrNull { it.isVisibleToUser && (LiScreen.txt(it).equals(answer, true) || LiScreen.txt(it).startsWith("$answer (", true)) }
                var opt = find()
                var tries = 0
                while (opt == null && tries++ < 60) {
                    if (!scrollList()) break
                    opt = find()
                }
                tappedExact = opt != null
                if (opt == null && !Regex("^(yes|no)$", RegexOption.IGNORE_CASE).matches(answer))
                    opt = LiScreen.everything().firstOrNull { it.isVisibleToUser && Regex("^others?\\b.*|.*not listed.*", RegexOption.IGNORE_CASE).matches(LiScreen.txt(it)) }
                if (opt != null) LiScreen.press(opt) else LiScreen.svc()?.back()
                delay(800)
            }
            "multi" -> {
                // A list of check boxes: every option named in the answer ("Python; SQL") is ticked, the others left alone.
                val want = answer.split(";").map { it.trim() }.filter { it.isNotEmpty() }
                for (w in want) {
                    for (attempt in 0 until 3) {
                        val g = LiScreen.fields().firstOrNull { it.label == f.label } ?: locate(f.label, null) ?: break
                        val row = g.optionNodes.entries.firstOrNull { it.key.equals(w, true) }?.value ?: break
                        if (row.isChecked) break
                        row.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN.id); delay(400)
                        val now = (LiScreen.fields().firstOrNull { it.label == f.label }?.optionNodes?.entries?.firstOrNull { it.key.equals(w, true) }?.value) ?: row
                        if (attempt == 0) { if (!now.performAction(AccessibilityNodeInfo.ACTION_CLICK)) LiScreen.tap(now) } else LiScreen.tap(now)
                        delay(600)
                    }
                }
                li("ticked “$answer” for “${f.label.take(50)}”")
            }
        }
    }

    /** Scrolls the open list one page; false at its end. */
    private suspend fun scrollList(): Boolean {
        val list = LiScreen.everything().filter { it.isScrollable && it.isVisibleToUser }.maxByOrNull { LiScreen.bounds(it).height() } ?: return false
        val before = LiScreen.screenSignature()
        if (!list.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) { val r = LiScreen.bounds(list); LiScreen.svc()?.swipe(r.exactCenterX(), r.top + r.height() * 0.85f, r.exactCenterX(), r.top + r.height() * 0.2f, 300) }
        delay(500)
        return LiScreen.screenSignature() != before
    }

    /** Opens a dropdown, reads its options, closes it. */
    private suspend fun readDropdown(node: AccessibilityNodeInfo, full: Boolean = false): List<String> {
        val before = LiScreen.everything().map { LiScreen.txt(it) }.toSet()
        LiScreen.press(node); delay(1_200)
        // Long lists (schools) show a few at a time: scrolled to the end, so "Other" and the rest are offered too.
        val opts = LinkedHashSet<String>()
        for (pass in 0 until 60) {
            checkYield()
            opts.addAll(LiScreen.everything().filter { it.isVisibleToUser }.map { LiScreen.txt(it) }.filter { it.isNotEmpty() && it !in before && !it.equals("Select an option", true) })
            if (!full || opts.size >= 500 || !scrollList()) break
        }
        LiScreen.svc()?.back(); delay(700)
        return opts.take(500)
    }

    /** A place box ("Location (city)") shows suggestions under it: the first one that holds what was typed is chosen. */
    private suspend fun pickSuggestion(typed: String) {
        val hit = LiScreen.everything().filter { it.isVisibleToUser && !it.isEditable && LiScreen.txt(it).startsWith(typed, true) && LiScreen.txt(it).length > typed.length }.firstOrNull()
        if (hit != null) { LiScreen.press(hit); delay(600) }
    }

    /** Closes an open Easy Apply form without sending it (Back, then Discard), and the job sheet. */
    private suspend fun discardForm() {
        for (i in 0 until 4) {
            val nodes = LiScreen.everything()
            val discard = nodes.firstOrNull { LiScreen.txt(it) == "Discard" }
            if (discard != null) { LiScreen.press(discard); delay(1_200); continue }
            if (!LiScreen.formOpen(nodes)) break
            (LiScreen.byDesc(Regex("Go back"), nodes))?.let { LiScreen.press(it) } ?: LiScreen.svc()?.back()
            delay(1_200)
        }
    }

    internal fun checkYield() { if (TabletLock.mustYield()) throw Yield() }

    internal suspend fun waitFor(ms: Long, ok: () -> Boolean): Boolean {
        val until = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < until) { if (ok()) return true; checkYield(); delay(500) }
        return ok()
    }

    /** Opens LinkedIn's job search, Easy Apply only, newest first; turns the Easy Apply filter on when the link did not. */
    /**
     * Presses the company-site Apply button and reads the address it opens: LinkedIn shows it in a Chrome tab, whose Share sheet
     * prints the full link. Nothing is filled or sent there; the tab is closed again. -> the https link, or "".
     */
    suspend fun companyLink(button: AccessibilityNodeInfo, proceed: (() -> AccessibilityNodeInfo?)? = null): String {
        val svc = LiScreen.svc() ?: return ""
        fun nodes() = svc.allRoots().filter { it.packageName?.toString() != LiScreen.PKG }.flatMap { LiScreen.all(it) }
        fun chrome() = svc.allRoots().any { it.packageName?.toString() == "com.android.chrome" }
        LiScreen.press(button)
        if (proceed != null) { waitFor(6_000) { proceed() != null }; proceed()?.let { LiScreen.press(it) } }
        if (!waitFor(20_000) { chrome() }) { lw("company link: Chrome did not open; screen: ${LiScreen.summary(8)}"); return "" }
        delay(5_000)                                   // the employer's redirects settle on the job's own page
        var link = ""
        var sheetGone = false                          // "Stashr Hub" in the share sheet closes the sheet itself
        fun shareButton() = nodes().firstOrNull { it.isClickable && LiScreen.desc(it).startsWith("Share", true) }
        waitFor(10_000) { shareButton() != null }      // a slow page draws its bar late
        val share = shareButton()
        if (share != null) {
            val shareAt = System.currentTimeMillis()
            LiScreen.press(share)
            val url = Regex("https://[^\\s\"<>]+")
            // Chrome's share sheet shows a title and "Copy URL", not the link: "Stashr Hub" in the sheet receives it (LinkShareActivity).
            if (waitFor(8_000) { nodes().any { LiScreen.txt(it).equals("Stashr Hub", true) || LiScreen.desc(it).equals("Stashr Hub", true) } }) {
                nodes().firstOrNull { LiScreen.txt(it).equals("Stashr Hub", true) || LiScreen.desc(it).equals("Stashr Hub", true) }?.let { LiScreen.press(it) }
                val prefs = svc.getSharedPreferences(LinkShareActivity.PREFS, Context.MODE_PRIVATE)
                waitFor(6_000) { prefs.getLong("at", 0) >= shareAt && prefs.getString("curl", "").orEmpty().isNotEmpty() }
                if (prefs.getLong("at", 0) >= shareAt) { link = prefs.getString("curl", "").orEmpty(); sheetGone = true }
            }
            if (link.isEmpty()) waitFor(4_000) { link = nodes().firstNotNullOfOrNull { url.matchEntire(LiScreen.txt(it))?.value }.orEmpty(); link.isNotEmpty() }
            if (link.isEmpty()) lw("company link: Share opened but no link was found on screen: ${nodes().map { LiScreen.txt(it).ifEmpty { LiScreen.desc(it) } }.filter { it.length in 2..70 }.distinct().take(10)}")
            if (!sheetGone) { svc.back(); delay(1_000) }
        } else lw("company link: no Share button on the company page: ${nodes().map { LiScreen.desc(it).ifEmpty { LiScreen.txt(it) } }.filter { it.length in 2..40 }.distinct().take(14)}")
        svc.back(); delay(1_500)
        if (chrome()) nodes().firstOrNull { LiScreen.desc(it).equals("Close tab", true) }?.let { LiScreen.press(it); delay(1_000) }
        return link
    }

    /** ⋮ → Share → Copy link on the open job, then the copied text. Returns a LinkedIn job link, or null. Never applies. */
    /** Every window's nodes, not only LinkedIn's: the share sheet belongs to the system. */
    private fun allWindows(): List<AccessibilityNodeInfo> = LiScreen.svc()?.allRoots().orEmpty().flatMap { LiScreen.all(it) }

    /**
     * The link of the job on screen: ⋮ → Share → "Stashr Hub" (LinkShareActivity keeps the link LinkedIn sends with the job).
     * [expect] is the job title on the card: the link is kept only when the shared title holds it, so a link is never paired with the wrong job.
     */
    private suspend fun captureLink(ctx: Context, expect: String = ""): String? {
        return try {
            // The job's own ⋮ and Share are the top-right ones on screen: a search list also has a ⋮ and Share per card, lower down.
            fun topRight(words: Regex): AccessibilityNodeInfo? = LiScreen.everything()
                .filter { it.isVisibleToUser && (words.matches(LiScreen.desc(it)) || words.matches(LiScreen.txt(it))) }
                .sortedWith(compareBy({ LiScreen.bounds(it).top }, { -LiScreen.bounds(it).right }))
                .firstOrNull()
            // The job page must show this job's title before its link is taken: a link is paired with the job on screen, never with another one.
            if (expect.isNotEmpty() && LiScreen.everything().none { LiScreen.txt(it).equals(expect, ignoreCase = true) }) {
                lw("link: job page does not show \"$expect\"; screen: ${LiScreen.summary(8)}"); return null
            }
            val moreRe = Regex("(?i)more( options| actions)?")
            val more = topRight(moreRe)
            if (more == null) { lw("link: no ⋮ on screen; screen: ${LiScreen.summary(14)}"); return null }
            LiScreen.press(more); delay(1_200)
            // "Share" in the ⋮ menu is the one below the ⋮ button; a Share icon higher up on the job page is not the menu row.
            val shareRe = Regex("(?i)share( job| this job)?")
            val share = LiScreen.everything()
                .filter { it.isVisibleToUser && (shareRe.matches(LiScreen.desc(it)) || shareRe.matches(LiScreen.txt(it))) && LiScreen.bounds(it).top > LiScreen.bounds(more).bottom }
                .minByOrNull { LiScreen.bounds(it).top }
            if (share == null) { lw("link: no Share in ⋮ menu; screen: ${LiScreen.summary(14)}"); LiScreen.svc()?.back(); return null }
            if (!LiScreen.press(share)) LiScreen.svc()?.tapNode(share)
            delay(1_500)
            // The share sheet: "Stashr Hub" row. The row may need a swipe to show up.
            val hubRe = Regex("(?i)stashr hub")
            var hub: AccessibilityNodeInfo? = null
            for (k in 0 until 3) {
                hub = allWindows().firstOrNull { hubRe.matches(LiScreen.txt(it)) || hubRe.matches(LiScreen.desc(it)) }
                if (hub != null) break
                LiScreen.svc()?.swipe(1700f, 900f, 300f, 900f, 400); delay(700)
            }
            if (hub == null) { lw("link: Stashr Hub not in share sheet; screen: ${LiScreen.summary(14)}"); LiScreen.svc()?.back(); return null }
            // Only the share made now counts: the old saved link is cleared first, so a stale link is never paired with this job.
            val prefs = ctx.getSharedPreferences(LinkShareActivity.PREFS, Context.MODE_PRIVATE)
            prefs.edit().clear().commit()
            val since = System.currentTimeMillis()
            if (!LiScreen.press(hub)) LiScreen.svc()?.tapNode(hub)
            // The receiver saves the link and returns at once; wait up to 6 s for the share that came after this tap.
            var url = ""; var title = ""
            val end = System.currentTimeMillis() + 6_000
            while (System.currentTimeMillis() < end) {
                if (prefs.getLong("at", 0L) >= since) { url = prefs.getString("url", "").orEmpty(); title = prefs.getString("title", "").orEmpty(); break }
                delay(300)
            }
            if (url.isEmpty()) { lw("link: Stashr Hub got no job link; text: ${prefs.getString("text", "")?.take(120)}"); return null }
            // LinkedIn sends the link without the title on some jobs: then the link is kept, paired by the share made just now.
            if (expect.isNotEmpty() && title.isNotEmpty() && !title.contains(expect, ignoreCase = true)) {
                lw("link: shared title \"$title\" is not the job \"$expect\": link not kept"); return null
            }
            url
        } catch (_: Exception) { null }
    }

    /** Opens the job by its link. True only when the page shows this title and company; anything else falls back to the search. */
    private suspend fun openJobPage(ctx: Context, url: String, title: String, company: String): Boolean {
        if (!url.startsWith("https://") || !url.contains("linkedin.com/jobs/view/")) return false
        return try {
            ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).setPackage(LiScreen.PKG).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP))
            val t = Regex(Regex.escape(title.trim().take(40)), RegexOption.IGNORE_CASE)
            val c = Regex(Regex.escape(company.trim().take(30)), RegexOption.IGNORE_CASE)
            val ok = waitFor(15_000) { LiScreen.anyText(t) && LiScreen.anyText(c) }
            if (ok) delay(1_500)
            ok
        } catch (_: Exception) { false }
    }

    private suspend fun openSearch(ctx: Context, keywords: String, location: String, window: String = "", easyOnly: Boolean = true) {
        val posted = when (window) { "day" -> "&f_TPR=r86400"; "week" -> "&f_TPR=r604800"; else -> "" }
        if (LiScreen.anyText(Regex("^All filters$", RegexOption.IGNORE_CASE))) { LiScreen.svc()?.back(); delay(1_200) }
        val url = "https://www.linkedin.com/jobs/search/?keywords=" + Uri.encode(keywords) + (if (location.isNotEmpty()) "&location=" + Uri.encode(location) else "") + (if (easyOnly) "&f_AL=true" else "") + "&sortBy=DD" + posted
        ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).setPackage(LiScreen.PKG).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP))
        // LinkedIn's own error page ("Something went wrong on our end. Try refreshing the page.") is refreshed once.
        var refreshed = false
        if (!waitFor(20_000) {
            if (!refreshed && LiScreen.anyText(Regex("Something went wrong", RegexOption.IGNORE_CASE))) {
                (LiScreen.byText(Regex("Refresh", RegexOption.IGNORE_CASE)) ?: LiScreen.byDesc(Regex("Refresh", RegexOption.IGNORE_CASE)))?.let { refreshed = true; li("LinkedIn showed its error page: refreshing"); LiScreen.press(it) }
            }
            LiScreen.byDesc(Regex("Filter by Easy Apply")) != null || LiScreen.cards().isNotEmpty()
        }) {
            throw Stop("failed: LinkedIn's job search did not open (screen: ${LiScreen.summary()}). Is LinkedIn signed in?")
        }
        waitFor(10_000) { LiScreen.cards().isNotEmpty() }
        delay(1_000)
        // The app does not always honour the link's Easy Apply filter: the "Easy Apply" chip says whether it is on (its row is checked).
        if (easyOnly && !easyApplyOn()) {
            LiScreen.byDesc(Regex("Filter by Easy Apply"))?.let { LiScreen.press(it); waitFor(12_000) { easyApplyOn() }; delay(2_000) }
        }
    }

    /** True when the "Easy Apply" filter chip is switched on (the checkable row around it is checked). */
    private fun easyApplyOn(): Boolean {
        var n = LiScreen.byDesc(Regex("Filter by Easy Apply")) ?: return false
        for (i in 0 until 3) { if (n.isCheckable) return n.isChecked; n = n.parent ?: return false }
        return false
    }

    /** Takes the screen (WhatsApp first), keeps it awake, gives it back. Any Yield ends the run with "yield:". */
    @Volatile var keepScreen = false
    internal suspend fun run(ctx: Context, block: suspend () -> String): String {
        if (!AccessibilityHeal.ensure(ctx)) throw IllegalStateException("Turn on Stashr Hub in Accessibility settings")
        try { ctx.packageManager.getPackageInfo(LiScreen.PKG, 0) } catch (e: Exception) { throw IllegalStateException("LinkedIn is not installed") }
        val waBusy = WaLeadSender.isBusy() || WhatsAppSender.job?.done == false
        if (!TabletLock.tryLinkedIn(waBusy)) return "yield: The tablet is sending a WhatsApp message"
        val wasOff = ScreenGuard.wasOff(ctx)
        @Suppress("DEPRECATION")
        val wl = (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.FULL_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE, "stashr:linkedin")
        return try {
            wl.acquire(RUN_MS + 30_000)
            LiScreen.svc()?.hideKeyboard(true)
            kotlinx.coroutines.withTimeout(RUN_MS) { block() }
        } catch (e: Yield) {
            discardForm(); "yield: WhatsApp needed the tablet; this job goes back in line"
        } catch (e: Stop) {
            if (!e.result.startsWith("applied") && !e.result.startsWith("ready")) line("error", "screen: ${LiScreen.summary()}")
            e.result
        } catch (e: kotlinx.coroutines.TimeoutCancellationException) {
            line("error", "timeout, screen: ${LiScreen.summary()}")
            discardForm(); "failed: Took too long (screen: ${LiScreen.summary()})"
        } finally {
            LiScreen.svc()?.hideKeyboard(false)
            try { if (wl.isHeld) wl.release() } catch (e: Exception) { }
            if (!keepScreen) try { ctx.startActivity(Intent(ctx, com.tanush.stashr.hub.ui.DashboardActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) { }
            TabletLock.releaseLinkedIn()
            ScreenGuard.restore(ctx, wasOff)
        }
    }
}
