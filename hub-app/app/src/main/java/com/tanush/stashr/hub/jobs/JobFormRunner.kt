package com.tanush.stashr.hub.jobs

import android.content.Context
import android.content.Intent
import android.os.PowerManager
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.MotionEvent
import com.tanush.stashr.hub.core.Api
import com.tanush.stashr.hub.core.ScreenGuard
import com.tanush.stashr.hub.core.TabletLock
import com.tanush.stashr.hub.linkedin.LiScreen
import com.tanush.stashr.hub.whatsapp.WaLeadSender
import com.tanush.stashr.hub.whatsapp.WhatsAppSender
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.security.MessageDigest
import kotlin.coroutines.resume

/**
 * One company-site application on the tablet (server command job_apply; server utils/jobs/tablet.js sends it). The same steps and
 * rules as the laptop worker (jobs-autopilot/src/runner/runner.ts), in the Hub's own browser (JobFormActivity):
 *
 *   claim it → download the resume chosen for it (SHA-256 checked) → open the page → follow it to the form → for each step:
 *   stop for a CAPTCHA / sign-in / emailed code / closed posting; read the fields (assets/jobs/inpage.js); ask Stashr for the
 *   answers; fill each one and read it back (assets/jobs/jobfill.js; real taps and keystrokes where a field needs them) → report
 *   → on the last page ask the server (review): needs your answer / waiting for your approval / submit.
 *
 * Submit rules, enforced here AND on the server: the final button is tapped at most ONCE, only after the server's fence
 * (submit-intent) said yes for exactly the reviewed form, and only after this tablet wrote down that it is about to tap (so a crash
 * or restart never taps twice); no confirmation on the page → "unconfirmed", never "submitted". While it waits for your approval the
 * tablet is free for LinkedIn and WhatsApp: once you approve, the server sends the application again, it is filled again (the same
 * answers give the same review) and submitted. A WhatsApp reminder that needs the screen ends the run early; the application goes
 * back in line without using up an attempt.
 */
object JobFormRunner {
    private const val TAG = "StashrJobs"
    private const val RUN_MS = 18 * 60_000L
    private const val ANSWER_WAIT_MS = 270_000      // the form stays open this long for the models
    /** Nothing moving for this long (no field, step, page or server answer): the form is given up and the next one gets the tablet. */
    private const val STALL_MS = 90_000L
    private class Stalled : Exception("stalled")
    private const val PREFS = "stashr_jobs"
    private val ID = Regex("^[a-f0-9]{24}$")
    internal class Yield : Exception("yield")
    /** Ends the run. report = the server has not been told yet, so the application would stay "filling" until its lease ran out. */
    internal class Stop(val result: String, val report: Boolean = false) : Exception(result)

    suspend fun apply(ctx: Context, args: JSONObject, api: Api): String {
        val id = args.optString("applicationId")
        if (!ID.matches(id)) return "failed: no application id"
        val waBusy = WaLeadSender.isBusy() || WhatsAppSender.job?.done == false
        if (!TabletLock.tryLinkedIn(waBusy)) return "yield: The tablet is sending a WhatsApp message"
        val wasOff = ScreenGuard.wasOff(ctx)
        @Suppress("DEPRECATION")
        val wl = (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.FULL_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE, "stashr:jobform")
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        var claimed = false
        var beat: Job? = null
        val clicked = { prefs.getStringSet("clicked", emptySet())!!.contains(id) }
        try {
            wl.acquire(RUN_MS + 60_000)
            val claim = withContext(Dispatchers.IO) { api.post("/jobs/worker/claim", JSONObject().put("id", id)) }
            val app = claim.optJSONObject("application")
                ?: return "Nothing to fill: ${claim.optString("reason").ifEmpty { "the application is not waiting any more" }}"
            claimed = true
            // Filled again because the site never accepted it without a code or a CAPTCHA you now pass: the old tap does not count.
            if (app.optBoolean("again")) prefs.edit().putStringSet("clicked", prefs.getStringSet("clicked", emptySet())!! - id).commit()
            if (clicked()) {
                fail(api, id, "already_clicked", "Submit was tapped for this application before (the tablet restarted): check the outcome yourself.", false)
                return "failed: Submit was already tapped once for this application"
            }
            val res = claim.optJSONObject("resume")
            if (res == null) { fail(api, id, "no_resume", "Upload a resume on the Jobs page first.", false); return "failed: no resume uploaded" }
            val (bytes, headers) = withContext(Dispatchers.IO) { api.getBytes("/jobs/worker/applications/$id/resume", listOf("Content-Type")) }
            val sha = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
            if (sha != res.optString("sha256")) { fail(api, id, "resume_download", "The downloaded resume does not match its checksum.", true); return "failed: the resume download was damaged" }
            val mime = headers["Content-Type"]?.substringBefore(";")?.trim()?.ifEmpty { null } ?: "application/pdf"
            LiScreen.svc()?.hideKeyboard(true)
            val act = JobFormActivity.open(ctx)
            beat = CoroutineScope(Dispatchers.IO).launch {
                while (isActive) { delay(60_000); try { api.post("/jobs/worker/applications/$id/heartbeat", JSONObject()) } catch (e: Exception) { } }
            }
            val run = Run(ctx, api, id, app, Resume(bytes, res.optString("fileName").ifEmpty { "Resume.pdf" }, mime, sha), act, prefs)
            // The full time only while the form keeps moving.
            return withTimeout(RUN_MS) {
                coroutineScope {
                    run.moved()
                    val work = async { run.go() }
                    while (!work.isCompleted) {
                        withTimeoutOrNull(2_000) { work.join() }
                        if (!work.isCompleted && SystemClock.elapsedRealtime() - run.movedAt > STALL_MS) { work.cancel(); throw Stalled() }
                    }
                    work.await()
                }
            }
        } catch (e: Yield) {
            if (claimed && !clicked()) try { withContext(Dispatchers.IO) { api.post("/jobs/worker/applications/$id/release", JSONObject().put("reason", "a WhatsApp reminder needed the tablet")) } } catch (x: Exception) { }
            return "yield: WhatsApp needed the tablet; the application goes back in line"
        } catch (e: Stop) {
            if (e.report && claimed) fail(api, id, "window_closed", e.result.removePrefix("failed: "), !clicked())
            return e.result
        } catch (e: Stalled) {
            if (claimed) fail(api, id, "timeout", "Nothing moved on this form for ${STALL_MS / 1000} seconds.", !clicked())
            return "failed: The form stopped moving"
        } catch (e: TimeoutCancellationException) {
            if (claimed) fail(api, id, "timeout", "The tablet took more than 8 minutes on this form.", !clicked())
            return "failed: Took too long"
        } catch (e: Exception) {
            Log.w(TAG, "run crashed", e)
            if (claimed) fail(api, id, "crash", (e.message ?: e.javaClass.simpleName).take(300), !clicked())
            return "failed: ${(e.message ?: "crash").take(120)}"
        } finally {
            beat?.cancel()
            JobFormActivity.close()
            LiScreen.svc()?.hideKeyboard(false)
            try { if (wl.isHeld) wl.release() } catch (e: Exception) { }
            try { ctx.startActivity(Intent(ctx, com.tanush.stashr.hub.ui.DashboardActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) { }
            TabletLock.releaseLinkedIn()
            ScreenGuard.restore(ctx, wasOff)
        }
    }

    private suspend fun fail(api: Api, id: String, category: String, message: String, retry: Boolean) {
        try { withContext(Dispatchers.IO) { api.post("/jobs/worker/applications/$id/fail", JSONObject().put("category", category).put("message", message.take(400)).put("retry", retry)) } } catch (e: Exception) { }
    }

    internal fun checkYield() { if (TabletLock.mustYield()) throw Yield() }

    private class Resume(val bytes: ByteArray, val name: String, val mime: String, val sha: String) {
        val b64: String by lazy { Base64.encodeToString(bytes, Base64.NO_WRAP) }
    }

    /** A field as inpage.js reads it. */
    private class Field(val j: JSONObject) {
        val key: String get() = j.optString("key")
        val kind: String get() = j.optString("kind")
        val label: String get() = j.optString("label")
        val required: Boolean get() = j.optBoolean("required")
        val inputType: String get() = j.optString("inputType")
        val placeholder: String get() = j.optString("placeholder")
        val widget: String get() = j.optString("widget")
        val honeypot: Boolean get() = j.optBoolean("honeypot")
        val disabled: Boolean get() = j.optBoolean("disabled")
        val readOnly: Boolean get() = j.optBoolean("readOnly")
        val value: String get() = j.optString("value")
        var options: List<String>
            get() = j.optJSONArray("options")?.let { a -> (0 until a.length()).map { a.optString(it) } } ?: emptyList()
            set(v) { j.put("options", JSONArray(v)) }
    }

    private data class R(val ok: Boolean, val shown: String, val note: String)

    private fun norm(s: String) = s.replace(Regex("\\s+"), " ").trim().lowercase()
    private fun digits(s: String) = s.replace(Regex("\\D"), "")
    private val MONTHS = listOf("january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december")

    /** The laptop worker's sameValue: a value the page reformatted (phone masks, dates) still counts. */
    private fun sameValue(want: String, shown: String, f: Field): Pair<Boolean, String> {
        if (norm(want) == norm(shown)) return Pair(true, "")
        if (f.inputType == "tel") {
            val a = digits(want); val b = digits(shown)
            if (a.isNotEmpty() && b.isNotEmpty() && (a == b || a.endsWith(b) || b.endsWith(a))) return Pair(true, "shown as \"$shown\" (formatted)")
        }
        if ((f.inputType == "date" || f.kind == "date") && digits(want) == digits(shown)) return Pair(true, "date formatted")
        if (shown.isNotEmpty() && want.startsWith(shown) && shown.length < want.length) return Pair(false, "truncated to ${shown.length} characters")
        if (shown.isEmpty()) return Pair(false, "the page did not keep the value")
        return Pair(false, "the page shows \"${shown.take(60)}\" instead")
    }

    /** The checks you may clear yourself from the Jobs page. A sign-in is not one: a password is never passed along. */
    private val ASSIST_KINDS = setOf("captcha", "email_code", "mfa")

    private class Run(val ctx: Context, val api: Api, val id: String, val app: JSONObject, val resume: Resume, val act: JobFormActivity, val prefs: android.content.SharedPreferences) {
        var inpage: String = ctx.assets.open("jobs/inpage.js").bufferedReader().use { it.readText() }.trim()
        var jobfill: String = ctx.assets.open("jobs/jobfill.js").bufferedReader().use { it.readText() }
        val web get() = act.web
        val notes = ArrayList<String>()
        @Volatile var movedAt = SystemClock.elapsedRealtime()
        fun moved() { movedAt = SystemClock.elapsedRealtime() }

        /* ───────── the page ───────── */
        suspend fun js(expr: String): String = withContext(Dispatchers.Main) {
            if (act.closed || act.isFinishing) throw Stop("failed: The form window was closed on the tablet", report = true)
            // A page that navigates right after Submit can swallow the callback for good: without a limit the run sat here until its
            // 8 minute limit (the form was sent in 35 s, then 7 minutes lost). Past 15 s the call counts as "no answer" and the run goes on.
            withTimeoutOrNull(15_000) {
                suspendCancellableCoroutine<String> { c -> web.evaluateJavascript(expr) { v -> if (c.isActive) c.resume(v ?: "null") } }
            } ?: "null"
        }
        fun enc(a: Any?): String = when (a) {
            null -> "null"
            is String -> JSONObject.quote(a)
            is Boolean, is Number -> a.toString()
            is List<*> -> JSONArray(a).toString()
            else -> JSONObject.quote(a.toString())
        }
        suspend fun ensure() {
            if (js("Boolean(window.__sja && window.__sja.v === 3 && window.__sjaDetect)") != "true") { js("window.__sjaDetect = $inpage;"); js(jobfill) }
        }
        suspend fun call(fn: String, vararg args: Any?): Any? {
            ensure()
            val v = js("window.__sja.$fn(${args.joinToString(",") { enc(it) }})")
            return try { JSONTokener(v).nextValue().let { if (it == JSONObject.NULL) null else it } } catch (e: Exception) { null }
        }
        suspend fun str(fn: String, vararg a: Any?) = (call(fn, *a) as? String) ?: ""
        suspend fun bool(fn: String, vararg a: Any?) = call(fn, *a) == true
        suspend fun obj(fn: String, vararg a: Any?) = call(fn, *a) as? JSONObject
        suspend fun list(fn: String, vararg a: Any?): List<String> = (call(fn, *a) as? JSONArray)?.let { x -> (0 until x.length()).map { x.optString(it) } } ?: emptyList()
        fun JSONObject.strList(k: String): List<String> = optJSONArray(k)?.let { x -> (0 until x.length()).map { x.optString(it) } } ?: emptyList()
        fun JSONObject.strOrNull(k: String): String? = if (isNull(k)) null else optString(k).ifEmpty { null }

        /** A real touch at the middle of the element (it is scrolled into view first and measured again). */
        suspend fun tap(sel: String?): Boolean {
            if (sel.isNullOrEmpty()) return false
            moved()
            obj("at", sel) ?: return false
            delay(150)
            val at = obj("at", sel) ?: return false
            val scale = web.width / at.getDouble("vw")
            val x = (at.getDouble("x") * scale).toFloat(); val y = (at.getDouble("y") * scale).toFloat()
            val t = SystemClock.uptimeMillis()
            withContext(Dispatchers.Main) { web.dispatchTouchEvent(MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, x, y, 0).apply { source = InputDevice.SOURCE_TOUCHSCREEN }) }
            delay(70)
            withContext(Dispatchers.Main) { web.dispatchTouchEvent(MotionEvent.obtain(t, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, x, y, 0).apply { source = InputDevice.SOURCE_TOUCHSCREEN }) }
            delay(250)
            return true
        }
        /** Real keystrokes into the focused box (characters a keyboard has no key for are inserted as typed text). */
        suspend fun type(text: String) {
            withContext(Dispatchers.Main) { web.requestFocus() }
            val map = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD)
            for (ch in text) {
                moved()
                val evs = map.getEvents(charArrayOf(ch))
                if (evs == null) js("document.execCommand('insertText', false, ${JSONObject.quote(ch.toString())})")
                else withContext(Dispatchers.Main) { for (e in evs) web.dispatchKeyEvent(e) }
                delay(15)
            }
        }
        suspend fun key(code: Int) {
            withContext(Dispatchers.Main) {
                web.requestFocus()
                val t = SystemClock.uptimeMillis()
                web.dispatchKeyEvent(KeyEvent(t, t, KeyEvent.ACTION_DOWN, code, 0))
                web.dispatchKeyEvent(KeyEvent(t, t + 30, KeyEvent.ACTION_UP, code, 0))
            }
            delay(80)
        }
        suspend fun keysInto(f: Field, value: String, tab: Boolean = true) {
            str("focusKey", f.key)
            key(KeyEvent.KEYCODE_DEL)
            type(value)
            if (tab) key(KeyEvent.KEYCODE_TAB)
        }
        suspend fun navigate(url: String) { withContext(Dispatchers.Main) { web.loadUrl(url) }; waitLoad() }
        suspend fun waitLoad(max: Long = 25_000) {
            delay(600)
            val until = System.currentTimeMillis() + max
            while (System.currentTimeMillis() < until) {
                checkYield()
                if (!act.loading && js("document.readyState") == "\"complete\"") break
                delay(300)
            }
            settle()                                  // the page's scripts draw the form
            moved()
        }
        /** Waits until the number of controls on the page stops changing (0.5 to 2 s), instead of a fixed pause. */
        suspend fun settle() {
            var last = ""; var same = 0; var t = 0
            while (t < 8 && same < 2) {
                delay(250); t++
                val n = js("document.querySelectorAll('input,textarea,select,button,a').length")
                same = if (n == last && n != "0") same + 1 else 0; last = n
            }
        }
        suspend fun url(): String = withContext(Dispatchers.Main) { web.url ?: "" }

        /* ───────── the server ───────── */
        suspend fun post(path: String, body: JSONObject): JSONObject {
            moved()
            // /answers waits for the models (the page stays open); slow ones are parked by the server before this gives up.
            val asking = path == "answers" || path == "review"
            if (asking) { TabletLock.holdForm(); body.put("waitMs", ANSWER_WAIT_MS) }
            val r = coroutineScope {
                val alive = launch { while (true) { delay(20_000); moved() } }      // waiting for a model is not a stuck form
                try { withContext(Dispatchers.IO) { api.post("/jobs/worker/applications/$id/$path", body, timeoutMs = if (asking) ANSWER_WAIT_MS + 30_000 else 30_000) } }
                finally { alive.cancel() }
            }
            moved()
            return r
        }
        /** No option matched by the written rules: the model reads the list like a person and picks the one that means the answer, or none. */
        suspend fun modelPick(label: String, value: String, options: List<String>): String? {
            if (value.isBlank() || options.isEmpty()) return null
            return try {
                val r = post("match", JSONObject().put("label", label).put("value", value).put("options", JSONArray(options.take(260))))
                r.optString("option").takeIf { it.isNotEmpty() }?.also { log("match", "the model read \"$value\" as \"$it\" for ${label.take(80)}") }
            } catch (e: Exception) { null }
        }
        suspend fun log(step: String, msg: String, level: String = "info") { try { post("log", JSONObject().put("level", level).put("step", step).put("msg", msg.take(500))) } catch (e: Exception) { } }
        suspend fun failNow(category: String, message: String, retry: Boolean): Nothing {
            try { post("fail", JSONObject().put("category", category).put("message", message.take(400)).put("retry", retry)) } catch (e: Exception) { }
            throw Stop(if (category in setOf("captcha", "login_required", "mfa", "email_code", "access_denied", "closed", "already_applied", "application_cap")) "blocked: $message" else "failed: $message")
        }

        /* ───────── one field ───────── */
        suspend fun detectWithOptions(root: String): List<Field> {
            val arr = call("detect", root) as? JSONArray ?: return emptyList()
            val fields = (0 until arr.length()).map { Field(arr.getJSONObject(it)) }
            for (f in fields) {
                if (f.kind == "combobox" && f.options.isEmpty() && !f.honeypot && !f.disabled && f.widget in setOf("react-select", "workday-listbox", "aria-combobox")) {
                    checkYield()
                    tap(str("control", f.key, f.widget))
                    var seen = emptyList<String>(); var t = 0
                    while (t++ < 8 && seen.isEmpty()) { delay(200); seen = list("options") }
                    f.options = seen.distinct().take(80)
                    key(KeyEvent.KEYCODE_ESCAPE); key(KeyEvent.KEYCODE_ESCAPE)
                    // A list left open lies over the next box: the tap meant for that box would pick one of these options.
                    var c = 0
                    while (c++ < 3 && list("options").isNotEmpty()) { js("document.activeElement && document.activeElement.blur()"); delay(250) }
                }
            }
            return fields
        }

        suspend fun fill(f: Field, value0: String): R {
            val value = if (f.kind in setOf("select", "combobox", "radio", "buttons") && f.options.isNotEmpty()) (call("matchOption", value0, f.options, f.label) as? String) ?: value0 else value0
            if (f.kind == "file") {
                val held = list("upload", f.key, resume.b64, resume.name, resume.mime)
                var st = obj("uploadState", resume.name)
                val limit = if (resume.name in held) 2 else 20
                var t = 0
                while (st != null && !st.optBoolean("shown") && !st.optBoolean("failed") && t < limit) { delay(1000); st = obj("uploadState", resume.name); t++ }
                t = 0
                while (st != null && st.optBoolean("shown") && st.optBoolean("busy") && t < 30) { delay(1000); st = obj("uploadState", resume.name); t++ }
                if (st?.optBoolean("failed") == true) return R(false, "", "the site rejected the file")
                if (st?.optBoolean("busy") == true) return R(false, resume.name, "the upload was still in progress after 30 s")
                val ok = resume.name in held || st?.optBoolean("shown") == true
                return R(ok, if (st?.optBoolean("shown") == true) resume.name else held.joinToString(", "), if (ok) "" else "the file did not attach")
            }
            when (f.kind) {
                "text", "textarea", "number" -> {
                    var shown = str("setText", f.key, value)
                    var v = sameValue(value, shown, f)
                    if (!v.first && f.inputType == "tel" && digits(value).isNotEmpty()) { keysInto(f, digits(value).replace(Regex("^91(?=\\d{10}$)"), "")); shown = str("shown", f.key, f.kind); v = sameValue(value, shown, f) }
                    if (!v.first) { keysInto(f, value); shown = str("shown", f.key, f.kind); v = sameValue(value, shown, f) }
                    return R(v.first, shown, v.second)
                }
                "date" -> {
                    var iso = value.trim()
                    Regex("^(\\d{1,2})[/.-](\\d{1,2})[/.-](\\d{4})$").find(iso)?.let { m -> iso = "${m.groupValues[3]}-${m.groupValues[2].padStart(2, '0')}-${m.groupValues[1].padStart(2, '0')}" }
                    if (!Regex("^\\d{4}-\\d{2}-\\d{2}$").matches(iso)) return R(false, "", "\"${value.take(40)}\" is not a date")
                    if (f.widget != "text-date") { val shown = str("setText", f.key, iso); val v = sameValue(iso, shown, f); return R(v.first, shown, v.second) }
                    val (y, mo, d) = iso.split("-")
                    val ph = norm(f.placeholder)
                    val typed = if (ph.startsWith("dd")) "$d/$mo/$y" else if (ph.startsWith("yyyy")) iso else "$mo/$d/$y"
                    keysInto(f, typed, tab = false)
                    delay(300)
                    val cal = str("calendarChoice")
                    if (cal.isNotEmpty()) key(KeyEvent.KEYCODE_ENTER)   // only a calendar takes Enter; on a bare box it would send the form
                    key(KeyEvent.KEYCODE_ESCAPE); key(KeyEvent.KEYCODE_TAB)
                    val shown = str("value", f.key)
                    if (cal.isNotEmpty()) {
                        val c = Regex("(january|february|march|april|may|june|july|august|september|october|november|december)\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})", RegexOption.IGNORE_CASE).find(cal)
                        val same = c != null && c.groupValues[3].toInt() == y.toInt() && MONTHS.indexOf(c.groupValues[1].lowercase()) + 1 == mo.toInt() && c.groupValues[2].toInt() == d.toInt()
                        if (!same) return R(false, shown, "the calendar chose \"$cal\" instead of $iso")
                    }
                    val ok = shown.isNotEmpty() && (digits(shown) == digits(typed) || norm(shown) == norm(typed))
                    return R(ok, shown, if (ok) "" else "the page shows \"$shown\" for $typed")
                }
                "select" -> {
                    var r = obj("setSelect", f.key, value, f.label) ?: return R(false, "", "the dropdown is gone")
                    // A list that depends on an earlier answer (state after country) is filled by the site a moment later.
                    var t = 0
                    while (!r.optBoolean("ok") && t++ < 6) { delay(700); r = obj("setSelect", f.key, value, f.label) ?: r }
                    if (!r.optBoolean("ok")) modelPick(f.label, value, f.options)?.let { r = obj("setSelect", f.key, it, f.label) ?: r }
                    return R(r.optBoolean("ok"), r.optString("shown"), r.optString("note"))
                }
                "radio", "checkboxes" -> {
                    val r = obj("setChoice", f.key, f.kind, value, f.options) ?: return R(false, "", "the choices are gone")
                    if (r.optBoolean("ok")) return R(true, r.optString("shown"), "")
                    for (s in r.strList("taps")) tap(s)
                    val shown = str("choiceShown", f.key, f.options)
                    val wanted = if (f.kind == "radio") listOf(value) else value.split(Regex("\\s*[,;]\\s*")).filter { it.isNotEmpty() }
                    val ok = wanted.all { w -> shown.split(", ").any { norm(it) == norm(w) } }
                    return R(ok, shown, if (ok) "" else r.optString("note"))
                }
                "checkbox" -> {
                    val on = Regex("^(yes|true|on|checked|i agree|agree|1)$", RegexOption.IGNORE_CASE).matches(value.trim())
                    val r = obj("setCheckbox", f.key, on) ?: return R(false, "", "the box is gone")
                    if (r.optBoolean("ok")) return R(true, r.optString("shown"), "")
                    tap(r.strOrNull("tap"))
                    val now = bool("checked", f.key)
                    return R(now == on, if (now) "Yes" else "No", "")
                }
                "buttons" -> {
                    val r = obj("pressButton", f.key, value) ?: return R(false, "", "the buttons are gone")
                    if (r.optBoolean("ok")) return R(true, value, "")
                    tap(r.strOrNull("tap"))
                    val ok = bool("buttonPressed", f.key, value)
                    return R(ok, if (ok) value else "", if (ok) "" else r.optString("note").ifEmpty { "the button did not stay selected" })
                }
                "combobox" -> return combobox(f, value)
            }
            return R(false, "", "unsupported field kind ${f.kind}")
        }

        suspend fun combobox(f: Field, value: String): R {
            if (f.widget == "datalist") { val shown = str("setText", f.key, value); return R(norm(shown) == norm(value), shown, "") }
            if (f.widget == "lever-location") {
                var head = value.split(",")[0].trim(); val tail = value.split(",").drop(1).joinToString(",").trim()
                keysInto(f, head.take(40), tab = false)
                var texts = emptyList<String>()
                for (t in 0 until 30) { texts = list("leverItems", f.key); if (texts.any { norm(it).startsWith(norm(head)) }) break; delay(500) }
                // The list may know the city by its new name ("Gurgaon" is "Gurugram" there, and Bangalore is Bengaluru): type the other name once.
                if (texts.none { norm(it).startsWith(norm(head)) }) {
                    val other = mapOf("gurgaon" to "Gurugram", "gurugram" to "Gurgaon", "bangalore" to "Bengaluru", "bengaluru" to "Bangalore", "bombay" to "Mumbai", "madras" to "Chennai")[head.lowercase()]
                    if (other != null) {
                        head = other
                        keysInto(f, head.take(40), tab = false)
                        for (t in 0 until 30) { texts = list("leverItems", f.key); if (texts.any { norm(it).startsWith(norm(head)) }) break; delay(500) }
                    }
                }
                val country = if (Regex("india", RegexOption.IGNORE_CASE).containsMatchIn(tail)) Regex("(\\bind|india)\\s*$", RegexOption.IGNORE_CASE) else if (tail.isNotEmpty()) Regex(Regex.escape(tail), RegexOption.IGNORE_CASE) else null
                var i = texts.indexOfFirst { norm(it).startsWith("${norm(head)},") && (country == null || country.containsMatchIn(it)) }
                if (i < 0 && country == null) i = texts.indexOfFirst { norm(it).startsWith(norm(head)) }
                if (i < 0) { key(KeyEvent.KEYCODE_ESCAPE); return R(false, "", "no location result for \"$value\" (searched \"$head\", the list showed ${texts.size}: ${texts.take(4).joinToString(" | ") { it.take(40) }})") }
                tap("[data-sja-loc=\"$i\"]")
                delay(300)
                val p = obj("leverPicked", f.key)
                val ok = p != null && p.optString("picked").isNotEmpty() && norm(p.optString("shown")) == norm(texts[i])
                return R(ok, p?.optString("shown") ?: "", if (ok) "picked \"${texts[i]}\"" else "the location was not picked")
            }
            // React-Select / ARIA combobox / Workday list: open it, type to filter, tap the matching option.
            val control = str("control", f.key, f.widget)
            tap(control)
            delay(250)                                // a list that closes on blur may still have a close timer running
            if (f.widget != "workday-listbox") { type(value.take(40)); delay(if (f.widget == "react-select") 400L else 1200L) }
            // A searched list (a city, a school) arrives from the site's server: the tablet's network needs longer than one look.
            suspend fun await(v: String): JSONObject? { for (t in 0 until 12) { obj("best", v, f.label)?.let { return it }; delay(400) }; return null }
            // Wait first: tapping a list that is still loading closes it, which throws the typed text away.
            var picked = await(value)
            if (picked == null && list("options").isEmpty()) {
                tap(control); delay(500)
                if (f.widget != "workday-listbox") type(value.take(40))
                picked = await(value)
            }
            val head = value.split(",")[0].trim()
            if (picked == null && head.isNotEmpty() && head != value && f.widget != "workday-listbox") {
                bool("clearCombo", f.key); type(head.take(40)); delay(800); picked = await(head)
            }
            if (picked == null && f.widget != "workday-listbox") for (alt in list("searchAlternatives", value, f.label)) {
                bool("clearCombo", f.key); type(alt); delay(800)
                picked = await(if (alt == "Other") "Other" else value)
                if (picked != null) break
            }
            // Last: the whole list, opened without typing (typing filters some lists down to nothing).
            if (picked == null && f.widget != "workday-listbox") {
                bool("clearCombo", f.key); key(KeyEvent.KEYCODE_ESCAPE); tap(control); picked = await(value)
            }
            // The list is open in front of us: the model picks the option that means the answer.
            var byModel: String? = null
            if (picked == null) modelPick(f.label, value, list("options"))?.let { byModel = it; picked = await(it) }
            if (picked == null) {
                val seen = "typed \"${str("value", f.key).take(30)}\", list: ${list("options").take(3).joinToString("/").take(90).ifEmpty { "empty" }}"
                key(KeyEvent.KEYCODE_ESCAPE); return R(false, "", "no option \"$value\"; $seen")
            }
            val chosen = picked ?: return R(false, "", "no option \"$value\"")
            val pickedText = chosen.optString("text")
            tap(chosen.optString("sel"))
            var shown = str("shown", f.key, f.kind)
            var t = 0
            while (shown.isEmpty() && t < 8) { delay(250); shown = str("shown", f.key, f.kind); t++ }
            val want0 = norm(value.split(",")[0])
            val partOfPicked = norm(shown).isNotEmpty() && (norm(pickedText).startsWith(norm(value)) || norm(pickedText).startsWith(want0)) && norm(pickedText).contains(norm(shown))
            val meant = norm(shown) == norm(pickedText) && (call("matchOption", value, listOf(pickedText), f.label) as? String) == pickedText
            // "Other (School Not Listed)" asked, the list's own "0 - Other" tapped: that is the answer.
            val otherPick = norm(shown) == norm(pickedText) && Regex("other|not listed").containsMatchIn(norm(value)) && Regex("\\bother\\b|not listed").containsMatchIn(norm(pickedText))
            val ok = otherPick || norm(shown) == norm(value) || (norm(shown).contains(norm(value)) && norm(value).length > 2) || partOfPicked || meant || (byModel != null && norm(shown) == norm(pickedText) && norm(pickedText) == norm(byModel!!))
            return R(ok, shown, if (ok) "" else "the dropdown shows \"$shown\"")
        }

        /* ───────── the application ───────── */
        suspend fun go(): String {
            // The server's copy of the page scripts, so fixes arrive without a new app; the app's own copy if it cannot be had.
            try {
                val s = post("script", JSONObject())
                if (s.optString("jobfill").contains("__sja") && s.optString("inpage").isNotEmpty()) { jobfill = s.optString("jobfill"); inpage = s.optString("inpage").trim() }
            } catch (e: Exception) { Log.w(TAG, "using the app's own form scripts: ${e.message}") }
            val startUrl = app.optString("applyUrl").ifEmpty { app.optString("url") }
            if (!startUrl.startsWith("https://") && !startUrl.startsWith("http://")) failNow("unsupported", "The application has no web address.", false)
            log("tablet", "opening the form on the tablet")
            navigate(startUrl)
            var ats = str("ats").ifEmpty { app.optString("ats") }
            for (i in 0 until 4) {
                checkYield()
                val p = obj("prepare", ats) ?: break
                if (p.optBoolean("ready")) break
                val go = p.strOrNull("goto")
                if (go != null) navigate(go) else { tap(p.strOrNull("tap")); waitLoad(12_000) }
                ats = str("ats").ifEmpty { ats }
            }
            /** Reads the page top to bottom, as a person scrolls before looking for the button. */
            suspend fun scrollThrough() { for (part in listOf(0.34, 0.67, 1.0, 0.0)) { bool("scrollPage", part); delay(350) } }
            /** The model chooses among the page's buttons ("open" the form, or "submit" it). -> the button, or null */
            suspend fun askModel(kind: String): JSONObject? {
                scrollThrough()
                val buttons = call("candidates") as? JSONArray ?: return null
                log("tablet", "page buttons seen: ${buttons.length()}" + (if (buttons.length() > 0) " (" + (0 until minOf(buttons.length(), 6)).joinToString(" | ") { buttons.getJSONObject(it).optString("text").take(24) } + ")" else ""))
                // A plain "Apply" / "Apply now" / "Apply for this role" needs no model: it is pressed at once (the model call used to take 10-30 s, sometimes more).
                if (kind == "open") {
                    val plain = Regex("^\\s*(apply( now| here)?|apply for (this |the )?(job|role|position|opening)|i['’]?m interested)\\s*$", RegexOption.IGNORE_CASE)
                    for (i in 0 until buttons.length()) { val b = buttons.getJSONObject(i); if (plain.matches(b.optString("text"))) { log("tablet", "pressing \"${b.optString("text")}\" to open the form"); return b } }
                }
                val r = try { post("navigate", JSONObject().put("kind", kind).put("title", str("stepName", ats)).put("buttons", buttons)) } catch (e: Exception) { return null }
                val b = buttons.optJSONObject(r.optInt("i", -1)) ?: return null
                log("tablet", "the model chose \"${b.optString("text")}\" to $kind the form")
                return b
            }
            scrollThrough()
            log("tablet", "form opened ($ats)")

            val all = ArrayList<JSONObject>()
            val pending = JSONArray()
            val answerBlockers = JSONArray()
            var resumeUploaded = false; var resumeShown = ""
            var root = ""
            var lastMissing = emptyList<String>(); var lastErrors = emptyList<String>()
            var submit: JSONObject? = null
            var modelSubmit: JSONObject? = null
            var openRound = 0
            while (true) {
            for (step in 0 until 12) {
                checkYield()
                blockers()
                root = str("root", ats)
                var fields = detectWithOptions(root)
                var wait = 0
                while (fields.isEmpty() && step == 0 && wait < 5) {
                    delay(3000); blockers(); root = str("root", ats); fields = detectWithOptions(root); wait++
                }
                // No form to be seen: the model presses what a person would (two tries).
                var asked = 0
                while (fields.isEmpty() && step == 0 && asked < 2) {
                    asked++
                    val b = askModel("open") ?: break
                    tap(b.optString("sel")); waitLoad(12_000); delay(1_500); blockers()
                    ats = str("ats").ifEmpty { ats }; root = str("root", ats); fields = detectWithOptions(root)
                }
                val stepName = str("stepName", ats)
                if (fields.isEmpty()) {
                    if (step == 0) failNow("unsupported", "No application form was found on the page.", false)
                    notes.add("No form fields on step \"$stepName\"")
                }
                // Ask Stashr for this page's answers (the server keeps what only you can answer for Telegram).
                val arr = JSONArray(); fields.forEach { arr.put(it.j) }
                val set = post("answers", JSONObject().put("fields", arr))
                set.optJSONArray("pending")?.let { for (k in 0 until it.length()) pending.put(it.get(k)) }
                set.optJSONArray("autoBlockers")?.let { for (k in 0 until it.length()) answerBlockers.put(it.get(k)) }
                val byKey = HashMap<String, JSONObject>()
                set.optJSONArray("answers")?.let { for (k in 0 until it.length()) it.getJSONObject(k).let { a -> byKey[a.optString("key")] = a } }
                val results = ArrayList<JSONObject>()
                for (f in fields) {
                    checkYield(); moved()
                    val a = byKey[f.key]
                    val action = a?.optString("action") ?: if (f.honeypot) "skip" else if (f.required) "manual" else "skip"
                    val base = JSONObject().put("key", f.key).put("label", f.label).put("kind", f.kind).put("required", f.required).put("action", action)
                        .put("value", a?.optString("value") ?: "").put("verified", a?.optBoolean("verified") ?: false).put("source", a?.optString("source") ?: "none")
                        .put("category", a?.optString("category") ?: if (f.honeypot) "honeypot" else "general").put("sensitive", a?.optBoolean("sensitive") ?: false).put("confidence", a?.optDouble("confidence", 0.0) ?: 0.0)
                    if ((f.disabled || f.readOnly) && f.kind != "file") { results.add(base.put("action", "skip").put("value", "").put("shownAs", f.value).put("ok", !f.required || f.value.isNotBlank()).put("verified", true).put("source", "page").put("note", if (f.disabled) "disabled on the page" else "read-only (set by the site)")); continue }
                    if (f.honeypot || action == "skip" || action == "manual") { results.add(base.put("shownAs", "").put("ok", action == "skip").put("note", a?.optString("reason") ?: if (f.honeypot) "bot trap: never filled" else "")); continue }
                    val value = a?.optString("value") ?: ""
                    if (action == "fill" && f.value.isNotBlank() && f.kind != "file" && norm(f.value) == norm(value)) { results.add(base.put("shownAs", f.value).put("ok", true).put("note", "already filled")); continue }
                    val r = try { fill(f, value) } catch (e: Yield) { throw e } catch (e: Stop) { throw e } catch (e: Exception) { R(false, "", "could not fill: ${(e.message ?: "").take(120)}") }
                    if ((action == "upload_resume" || f.kind == "file") && r.ok) { resumeUploaded = true; resumeShown = r.shown }
                    results.add(base.put("shownAs", r.shown).put("ok", r.ok).put("note", r.note.ifEmpty { a?.optString("reason") ?: "" }))
                }
                all.addAll(results)
                val after = (call("detect", root) as? JSONArray)?.let { x -> (0 until x.length()).map { Field(x.getJSONObject(it)) } } ?: emptyList()
                lastMissing = after.filter { it.required && !it.honeypot && !it.disabled && it.value.isBlank() }.map { it.label.ifEmpty { it.key } }
                lastErrors = list("errors")
                // A dropdown we did not mean to answer but that now holds a value was set by a stray tap: never send that.
                val left = results.filter { it.optString("action") in setOf("skip", "manual") }.map { it.optString("key") }.toSet()
                val wasEmpty = fields.filter { it.kind == "combobox" && it.value.isBlank() }.map { it.key }.toSet()
                val stray = after.filter { it.key in wasEmpty && it.key in left && it.value.isNotBlank() }.map { it.label.ifEmpty { it.key } }
                if (stray.isNotEmpty()) failNow("form_changed", "A dropdown was set by accident: " + stray.joinToString(", ").take(300), true)
                val stepBlockers = (call("blockers") as? JSONArray) ?: JSONArray()
                try {
                    post("progress", JSONObject().put("step", stepName).put("stepIndex", step).put("fields", JSONArray(results)).put("missingRequired", JSONArray(lastMissing))
                        .put("validationErrors", JSONArray(lastErrors)).put("resumeUploaded", resumeUploaded).put("resumeShownAs", resumeShown).put("blockers", stepBlockers))
                } catch (e: Exception) { Log.w(TAG, "progress not saved: ${e.message}") }
                val filled = results.count { it.optBoolean("ok") && it.optString("action") != "skip" }
                log("tablet", "step ${step + 1} \"${stepName.take(60)}\": ${fields.size} fields, $filled filled, ${lastMissing.size} required empty")
                // A required field the automation could not fill (not one waiting for you): this attempt fails and is retried later.
                val fillFailed = results.filter { it.optBoolean("required") && it.optString("action") !in setOf("manual", "skip") && !it.optBoolean("ok") }
                if (fillFailed.isNotEmpty()) failNow("fill_failed", "Could not fill: " + fillFailed.joinToString("; ") { "${it.optString("label")} (${it.optString("note")})" }.take(380), true)
                if (lastMissing.isNotEmpty()) { notes.add("Step \"$stepName\": ${lastMissing.size} required field(s) empty"); break }
                val btn = obj("buttons", ats, root)
                val next = btn?.optJSONObject("next") ?: break
                val before = url()
                tap(next.optString("sel"))
                waitLoad(10_000)
                if (str("stepName", ats) == stepName && url() == before) {
                    val errs = list("errors")
                    if (errs.isNotEmpty()) { notes.add("Next did not advance: ${errs.take(3).joinToString("; ")}"); lastErrors = errs; break }
                }
            }

            // The last page: review on the server.
            submit = obj("buttons", ats, root)?.optJSONObject("submit")
            modelSubmit = null
            if (submit == null && lastMissing.isEmpty() && pending.length() == 0) { modelSubmit = askModel("submit"); submit = modelSubmit }
            // A landing page: its "Apply Now" button opens the form, it does not send anything (no resume attached, hardly a field filled).
            // The button is pressed and the real form is filled; once only.
            val chosen = modelSubmit
            if (openRound == 0 && chosen != null && !resumeUploaded && all.size <= 2 &&
                Regex("^(apply|apply now|apply here|apply for (this )?(job|role|position)|start (your )?application|start application)$", RegexOption.IGNORE_CASE).matches(chosen.optString("text").trim())) {
                openRound++
                log("tablet", "\"${chosen.optString("text")}\" opens the form (landing page): pressing it and filling the real form")
                tap(chosen.optString("sel")); waitLoad(12_000); delay(1_500); blockers()
                ats = str("ats").ifEmpty { ats }; root = str("root", ats)
                all.clear(); lastMissing = emptyList(); lastErrors = emptyList()
                while (pending.length() > 0) pending.remove(0)
                while (answerBlockers.length() > 0) answerBlockers.remove(0)
                resumeUploaded = false; resumeShown = ""
                continue
            }
            break
            }
            val reviewFields = JSONArray()
            for (r in all) if (r.optString("action") == "fill" || r.optString("action") == "upload_resume")
                reviewFields.put(JSONObject().put("key", r.optString("key")).put("label", r.optString("label")).put("action", r.optString("action")).put("value", if (r.optString("action") == "upload_resume") resume.sha else r.optString("value")).put("verified", r.optBoolean("verified")))
            val pendingQs = JSONArray(); for (k in 0 until pending.length()) pending.optJSONObject(k)?.let { if (it.optString("questionId").isNotEmpty()) pendingQs.put(it) }
            if (submit == null && lastMissing.isEmpty() && pendingQs.length() == 0) failNow("no_submit_button", "The last page has no recognisable submit button.", false)
            // A form that never asks for a resume or CV (no file box, the words nowhere on the page) has nothing to upload: that is not "resume not verified".
            // The only thing on the form is an email box (Oracle / Phenom career sites start with an email check and send a code): that is no application, only you can do the code.
            val fillable = all.filter { it.optString("action") == "fill" || it.optString("action") == "upload_resume" }
            if (fillable.size == 1 && Regex("e-?mail", RegexOption.IGNORE_CASE).containsMatchIn(fillable[0].optString("label")) && lastMissing.isEmpty()) {
                failNow("login_required", "This site starts with an email check (a code is sent to you): only you can complete it.", false)
            }
            val resumeAsked = resumeUploaded || (try { call("mentionsResume") != false } catch (e: Exception) { true })
            if (!resumeAsked) log("tablet", "the form does not ask for a resume")
            val review = post("review", JSONObject().put("fields", reviewFields).put("answerBlockers", answerBlockers).put("missingRequired", JSONArray(lastMissing)).put("validationErrors", JSONArray(lastErrors))
                .put("resumeUploaded", resumeUploaded || !resumeAsked).put("resumeSha", resume.sha).put("pendingQuestions", pendingQs))
            val action = review.optString("action")
            val filled = all.count { it.optBoolean("ok") && it.optString("action") != "skip" }
            if (action == "needs_input") return "needs input: $filled fields filled, ${pendingQs.length() + lastMissing.size} question(s) for you"
            if (action != "submit") return "awaiting approval: $filled fields filled and checked, resume ${if (resumeUploaded) "attached" else "not attached"}; approve it on the website and the tablet submits it"

            // Submit: the form must be as reviewed; the server's fence; one tap; the confirmation.
            // In the way of Submit: a cookie banner over the button, an empty "Country code" box (Keka forms).
            val cookies = (call("dismissCookies") as? Number)?.toInt() ?: 0
            if (cookies > 0) { log("tablet", "closed a cookie banner"); delay(400) }
            val dial = call("fixDialCode")?.toString().orEmpty()
            if (dial == "opened") { delay(600); call("pickDialCode"); delay(400); log("tablet", "chose India (+91) as the country code") }
            else if (dial == "set") log("tablet", "set the country code to India (+91)")
            val now = (call("detect", root) as? JSONArray)?.let { x -> (0 until x.length()).map { Field(x.getJSONObject(it)) } } ?: emptyList()
            val changed = all.filter { it.optBoolean("ok") && it.optString("action") == "fill" && it.optString("kind") in setOf("text", "textarea", "number", "select") }
                .filter { r -> now.firstOrNull { it.key == r.optString("key") }?.let { it.value.trim() != r.optString("shownAs").trim() } == true }
            if (changed.isNotEmpty()) failNow("form_changed", "Values changed before submit: " + changed.joinToString(", ") { it.optString("label") }.take(300), true)
            val button = obj("buttons", ats, root)?.optJSONObject("submit") ?: modelSubmit ?: failNow("no_submit_button", "The submit button disappeared before submitting.", true)
            // A tap on a covered button goes to whatever covers it and nothing is sent: found out before the one attempt is used.
            val aim = obj("at", button.optString("sel"))
            if (aim != null && !aim.optBoolean("hit", true)) failNow("submit_covered", "Something covers the Submit button on the tablet (${aim.optString("cover")}).", true)
            val fence = post("submit-intent", JSONObject().put("hash", review.optString("hash")).put("auto", review.optBoolean("auto")))
            if (!fence.optBoolean("ok")) return "not submitted: the server refused (${fence.optString("reason")})"
            val beforeUrl = url()
            val beforeSuccess = (call("successCount") as? Number)?.toInt() ?: 0
            prefs.edit().putStringSet("clicked", (prefs.getStringSet("clicked", emptySet())!! + id).toList().takeLast(200).toSet()).commit()   // BEFORE the tap
            tap(button.optString("sel"))
            log("tablet", "submit tapped once")
            delay(2_500)
            log("tablet", "after the tap: " + (try { str("afterTap", button.optString("sel")) } catch (e: Exception) { "" }).take(200))
            var evidence: JSONObject? = null
            var blockedAfter: JSONObject? = null
            // 35 seconds in all, however long one look takes; the page scripts go in again after a navigation (call() checks).
            withTimeoutOrNull(35_000) {
                var t = 0
                while (evidence == null && blockedAfter == null) {
                    delay(750); t++; moved()
                    evidence = try { obj("confirmation", ats, beforeUrl, beforeSuccess) } catch (e: Stop) { throw e } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
                    if (evidence != null) break
                    val bl = (try { call("blockers") } catch (e: Stop) { throw e } catch (e: CancellationException) { throw e } catch (e: Exception) { null } as? JSONArray)
                    val hit = bl?.let { b -> (0 until b.length()).map { b.getJSONObject(it) }.firstOrNull { it.optBoolean("fatal") && it.optString("kind") in setOf("captcha", "email_code", "mfa", "login_required", "already_applied", "application_cap") } }
                    if (hit != null && t > 3) blockedAfter = hit
                }
            }
            // A code or a CAPTCHA after Submit: you finish it from the Jobs page, then the confirmation is looked for again.
            val help = blockedAfter as JSONObject?
            if (evidence == null && help != null && help.optString("kind") in ASSIST_KINDS && askYou(help.optString("kind"), help.optString("text"))) {
                blockedAfter = null
                var t = 0
                while (evidence == null && t++ < 20) {
                    delay(1_000); moved()
                    evidence = try { obj("confirmation", ats, beforeUrl, beforeSuccess) } catch (e: Stop) { throw e } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
                }
            }
            val proof = evidence
            if (proof != null) {
                post("submitted", JSONObject().put("evidence", proof.put("screenshot", "")).put("confirmed", true))
                return "submitted: ${app.optString("company")} confirmed it (${proof.optString("kind")})"
            }
            val errs = list("errors")
            val formStill = (call("formStill") as? Number)?.toInt() ?: 0
            if (errs.isNotEmpty() && formStill > 0) {
                try { post("fail", JSONObject().put("category", "rejected_on_submit").put("message", "The form showed errors after Submit: ${errs.take(3).joinToString("; ")}".take(400)).put("retry", false)) } catch (e: Exception) { }
                return "failed: the form showed errors after Submit"
            }
            val says = (try { str("pageSays") } catch (e: Exception) { "" }).take(600)
            log("tablet", "no confirmation; the page says: ${says.ifEmpty { "nothing" }}")
            post("submitted", JSONObject().put("evidence", JSONObject().put("kind", "none").put("url", url()).put("text", (blockedAfter as JSONObject?)?.optString("text") ?: says.ifEmpty { "No confirmation was seen." }).put("applicationId", "").put("screenshot", "")).put("confirmed", false))
            return "submitted but unconfirmed: no confirmation was seen"
        }

        /** A CAPTCHA / sign-in / emailed code / closed posting stops the run for you; nothing is bypassed.
         *  A code or a CAPTCHA you can clear yourself from the Jobs page first. */
        suspend fun blockers() {
            val b = call("blockers") as? JSONArray ?: return
            for (k in 0 until b.length()) {
                val x = b.getJSONObject(k)
                if (!x.optBoolean("fatal")) continue
                if (x.optString("kind") in ASSIST_KINDS && askYou(x.optString("kind"), x.optString("text"))) return blockers()
                failNow(x.optString("kind"), x.optString("text"), false)
            }
        }

        private suspend fun picture(): Triple<String, Int, Int> = withContext(Dispatchers.Main) {
            val w = web.width; val h = web.height
            if (w <= 0 || h <= 0) return@withContext Triple("", 0, 0)
            val scale = minOf(1f, 720f / w)
            val bmp = android.graphics.Bitmap.createBitmap((w * scale).toInt(), (h * scale).toInt(), android.graphics.Bitmap.Config.RGB_565)
            val canvas = android.graphics.Canvas(bmp)
            canvas.scale(scale, scale); canvas.translate(-web.scrollX.toFloat(), -web.scrollY.toFloat())
            web.draw(canvas)
            val out = java.io.ByteArrayOutputStream()
            bmp.compress(android.graphics.Bitmap.CompressFormat.JPEG, 60, out)
            val sent = Triple(Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP), bmp.width, bmp.height)
            bmp.recycle()
            sent
        }
        private suspend fun tapAt(fx: Double, fy: Double) {
            val x = (fx * web.width).toFloat(); val y = (fy * web.height).toFloat()
            val t = SystemClock.uptimeMillis()
            withContext(Dispatchers.Main) { web.dispatchTouchEvent(MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, x, y, 0).apply { source = InputDevice.SOURCE_TOUCHSCREEN }) }
            delay(70)
            withContext(Dispatchers.Main) { web.dispatchTouchEvent(MotionEvent.obtain(t, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, x, y, 0).apply { source = InputDevice.SOURCE_TOUCHSCREEN }) }
        }

        /** Shows you the form on the Jobs page and does what you do there, until the check is gone (true) or you do not come (false):
         *  three minutes without a touch, eight in all. */
        suspend fun askYou(kind: String, text: String): Boolean {
            return try {
                log("assist", "asking you: $kind")
                try { call("showHelp") } catch (e: Stop) { throw e } catch (e: CancellationException) { throw e } catch (e: Exception) { }
                val began = SystemClock.uptimeMillis()
                var last = began
                while (SystemClock.uptimeMillis() - last < 180_000 && SystemClock.uptimeMillis() - began < 480_000) {
                    moved()
                    val (image, w, h) = picture()
                    val r = post("assist", JSONObject().put("kind", kind).put("text", text).put("image", image).put("w", w).put("h", h))
                    val actions = r.optJSONArray("actions") ?: JSONArray()
                    var finished = false
                    for (i in 0 until actions.length()) {
                        val a = actions.getJSONObject(i)
                        last = SystemClock.uptimeMillis()
                        when (a.optString("type")) {
                            "tap" -> tapAt(a.optDouble("x"), a.optDouble("y"))
                            "type" -> type(a.optString("text"))
                            "key" -> key(if (a.optString("key") == "enter") KeyEvent.KEYCODE_ENTER else KeyEvent.KEYCODE_DEL)
                            "scroll" -> js("window.scrollBy(0, innerHeight * ${if (a.optDouble("y") < 0) -0.6 else 0.6})")
                            "done" -> finished = true
                            "skip" -> return false
                        }
                        delay(300)
                    }
                    delay(2_000)
                    val still = (call("blockers") as? JSONArray)?.let { b -> (0 until b.length()).any { b.getJSONObject(it).let { x -> x.optBoolean("fatal") && x.optString("kind") in ASSIST_KINDS } } } ?: false
                    if (!still) { log("assist", "you cleared it"); return true }
                    if (finished) return false
                }
                false
            } catch (e: Stop) { throw e } catch (e: CancellationException) { throw e } catch (e: Exception) {
                log("assist", "could not ask you: ${e.message}", "warn"); false
            } finally {
                try { post("assist", JSONObject().put("end", true)) } catch (e: Exception) { }
            }
        }
    }
}
