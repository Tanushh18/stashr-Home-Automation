package com.tanush.stashr.hub.linkedin

import android.graphics.Rect
import android.view.accessibility.AccessibilityNodeInfo
import com.tanush.stashr.hub.whatsapp.WhatsAppAccessibility

/**
 * Reading LinkedIn's screen through the Accessibility service. LinkedIn's app is Jetpack Compose: a form question is a label
 * (a TextView ending in "*" when it is required) followed by a View whose content description is the question, holding an
 * EditText, radio rows (checkable rows with the option's text) or a Spinner ("value. Label *"). Read on the tablet on 28 Nov 2026
 * (LinkedIn 4.1.1276); if LinkedIn changes its screens, the ids/texts seen are reported back so this can be tuned.
 */
object LiScreen {
    const val PKG = "com.linkedin.android"

    fun svc(): WhatsAppAccessibility? = WhatsAppAccessibility.instance
    fun root(): AccessibilityNodeInfo? = svc()?.rootOf(PKG)
    /** Every LinkedIn window (a dropdown or a dialog is a window of its own), topmost last. */
    fun roots(): List<AccessibilityNodeInfo> = svc()?.allRoots()?.filter { it.packageName?.toString() == PKG }.orEmpty()

    fun all(n: AccessibilityNodeInfo?, out: MutableList<AccessibilityNodeInfo> = ArrayList(), depth: Int = 0): List<AccessibilityNodeInfo> {
        if (n == null || depth > 60 || out.size > 3000) return out
        out.add(n)
        for (i in 0 until n.childCount) all(n.getChild(i), out, depth + 1)
        return out
    }
    fun everything(): List<AccessibilityNodeInfo> = roots().flatMap { all(it) }

    fun txt(n: AccessibilityNodeInfo?) = n?.text?.toString()?.trim().orEmpty()
    fun desc(n: AccessibilityNodeInfo?) = n?.contentDescription?.toString()?.trim().orEmpty()
    fun bounds(n: AccessibilityNodeInfo): Rect = Rect().also { n.getBoundsInScreen(it) }

    fun byText(re: Regex, nodes: List<AccessibilityNodeInfo> = everything()) = nodes.firstOrNull { re.matches(txt(it)) }
    fun byDesc(re: Regex, nodes: List<AccessibilityNodeInfo> = everything()) = nodes.firstOrNull { re.matches(desc(it)) }
    fun anyText(re: Regex, nodes: List<AccessibilityNodeInfo> = everything()) = nodes.any { re.containsMatchIn(txt(it)) || re.containsMatchIn(desc(it)) }

    fun press(n: AccessibilityNodeInfo?): Boolean = n != null && (svc()?.press(n) ?: false)

    /** Short description of the screen (texts only, never what is typed in a field) for a failure report. */
    fun summary(max: Int = 12): String = everything().filter { !it.isEditable }.map { txt(it).ifEmpty { desc(it) } }.filter { it.length in 2..60 }.distinct().take(max).joinToString(" | ")

    /* ------------------------------ job search results ------------------------------ */

    class Card(val title: String, val company: String, val location: String, val posted: String, val experience: String, val easyApply: Boolean, val titleNode: AccessibilityNodeInfo)

    /** The job cards on screen. A card is found by its "Dismiss <title> job" button; its texts are the title, company, place. */
    fun cards(): List<Card> {
        val nodes = everything().filter { it.isVisibleToUser }
        // Each card starts at its "Dismiss <title> job" button and ends where the next card starts (cards are stacked).
        val starts = nodes.mapNotNull { d -> DISMISS.matchEntire(desc(d))?.let { Pair(it.groupValues[1], bounds(d).top) } }.sortedBy { it.second }
        val out = ArrayList<Card>()
        for ((k, s) in starts.withIndex()) {
            val (title, top) = s
            val end = starts.getOrNull(k + 1)?.second ?: Int.MAX_VALUE
            val inside = nodes.filter { val b = bounds(it); b.top >= top - 8 && b.top < end - 8 && b.height() < 400 }.sortedWith(compareBy({ bounds(it).top }, { bounds(it).left }))
            // LinkedIn's "You're now using AI-powered job search" banner can sit over the list: never a card's company.
            val texts = inside.map { txt(it) }.filter { it.isNotEmpty() && it != " · " && it != "·" && !it.contains("AI-powered job search") }
            val ti = texts.indexOfFirst { it == title }
            val titleNode = inside.firstOrNull { txt(it) == title } ?: inside.firstOrNull { desc(it).startsWith(title) && !desc(it).startsWith("Dismiss") } ?: continue
            val after = if (ti >= 0) texts.drop(ti + 1) else texts
            val company = after.firstOrNull() ?: continue
            val location = after.getOrNull(1)?.takeIf { !it.startsWith("Posted") && it != "Easy Apply" && !Regex("ago$|alumni|applicant|reviewing|Viewed|Promoted", RegexOption.IGNORE_CASE).containsMatchIn(it) }.orEmpty()
            val posted = inside.map { desc(it) }.firstOrNull { it.startsWith("Posted ") }?.removePrefix("Posted ").orEmpty()
            val experience = texts.firstOrNull { text ->
                text != title && text != company && Regex(
                    "\\b(entry[ -]?level|associate|mid[ -]?senior|mid[ -]?level|senior|internship|\\d+\\+?\\s*(?:(?:-|to|–)\\s*\\d+\\+?)?\\s*(?:years?|yrs?))\\b",
                    RegexOption.IGNORE_CASE
                ).containsMatchIn(text)
            }.orEmpty()
            out.add(Card(title, company, location, posted, experience, texts.any { it == "Easy Apply" }, titleNode))
        }
        return out.distinctBy { it.title + "|" + it.company }
    }

    /**
     * The list that scrolls: with a form open, the form's own. The Easy Apply form can be a window of its own over the results (a tablet
     * shows both), and the tallest scrollable view of the whole screen is then the results behind it: the form never moved, so the
     * questions below the first screen were never read or answered ("Invalid input", "Could not fill ..."). Without a form: the tallest list
     * (the results; the filter chips above them scroll sideways and are short).
     */
    fun scrollList(nodes: List<AccessibilityNodeInfo> = everything()): AccessibilityNodeInfo? {
        val lists = nodes.filter { it.isScrollable && it.isVisibleToUser }
        if (lists.isEmpty()) return null
        val marker = nodes.firstOrNull { txt(it).startsWith("Apply to ") || PAGES.matches(txt(it)) || REVIEW.containsMatchIn(txt(it)) }
        if (marker != null) {
            val win = marker.windowId
            // The scrollable parent of one of the form's boxes ...
            for (box in nodes.filter { it.windowId == win && (it.isEditable || it.isCheckable || it.className?.toString() == "android.widget.Spinner") }) {
                var p = box.parent; var hops = 0
                while (p != null && hops < 30) { if (p.isScrollable) return p; p = p.parent; hops++ }
            }
            // ... else the tallest list of the form's window.
            lists.filter { it.windowId == win }.maxByOrNull { bounds(it).height() }?.let { return it }
        }
        return lists.maxByOrNull { bounds(it).height() }
    }

    /** The "Save this application?" sheet LinkedIn puts over a form when something closes it (a stray drag on the page, a tap outside). */
    fun savePromptShown(): Boolean = everything().any { txt(it) == "Save this application?" }

    /** Back closes only that sheet: the form is there again, with what was typed. -> true when it is gone. */
    suspend fun closeSavePrompt(): Boolean {
        for (i in 0 until 2) {
            if (!savePromptShown()) return true
            svc()?.global(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
            kotlinx.coroutines.delay(800)
        }
        return !savePromptShown()
    }

    /** Scrolls the results (or a form) one screen down. */
    fun scrollDown(): Boolean {
        val list = scrollList()
        if (list != null && list.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) return true
        val r = (list ?: root())?.let { bounds(it) } ?: return false
        return svc()?.swipe(r.exactCenterX(), r.top + r.height() * 0.8f, r.exactCenterX(), r.top + r.height() * 0.25f) ?: false
    }

    /** Scrolls one screen down and says whether anything moved (false at the end of the list). A list that ignores the scroll action is
     *  dragged with a finger instead. */
    suspend fun scrollDownChecked(): Boolean {
        val before = screenSignature()
        val list = scrollList()
        if (list != null && list.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) {
            kotlinx.coroutines.delay(450)
            if (screenSignature() != before) return true
        }
        // No scrollable list found: a drag over the whole screen can land on the dimmed area behind the form and close it.
        if (list == null && scrollList() == null && everything().any { txt(it).startsWith("Apply to ") || PAGES.matches(txt(it)) }) return false
        val r = (list ?: root())?.let { bounds(it) } ?: return false
        if (r.height() < 100) return false
        svc()?.swipe(r.exactCenterX(), r.top + r.height() * 0.8f, r.exactCenterX(), r.top + r.height() * 0.25f, 350) ?: return false
        kotlinx.coroutines.delay(700)
        return screenSignature() != before
    }

    /** Scrolls the tallest list back to its top. Some Easy Apply pages ignore the scroll action (it fails or does nothing):
     *  then the list is dragged down with a finger until nothing on screen moves any more. Only used inside a form. */
    suspend fun scrollToTop() {
        for (i in 0 until 15) {
            val list = scrollList() ?: return
            val before = screenSignature()
            val acted = list.performAction(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)
            if (acted) {
                kotlinx.coroutines.delay(400)
                if (screenSignature() != before) continue
            }
            val r = bounds(list)
            if (r.height() < 100) return
            svc()?.swipe(r.exactCenterX(), r.top + r.height() * 0.2f, r.exactCenterX(), r.top + r.height() * 0.85f, 350) ?: return
            kotlinx.coroutines.delay(700)
            val moved = screenSignature() != before
            if (!moved) return
        }
    }

    /** What is on screen and where: changes whenever a list moves. */
    fun screenSignature(): String = everything().filter { it.isVisibleToUser }.joinToString("|") { txt(it) + "/" + desc(it) + "@" + bounds(it).top }

    /** A real finger tap on the middle of a node (where it is now). */
    fun tap(n: AccessibilityNodeInfo?): Boolean = n != null && (svc()?.tapNode(n) ?: false)

    /* ------------------------------ Easy Apply form ------------------------------ */

    /* Labels read off a screenshot (ML Kit, on the tablet, offline), once per screen state. */
    private class Line(val text: String, val box: Rect)
    private var ocrKey = ""; private var ocrLines: List<Line> = emptyList()
    private val ocrThread = java.util.concurrent.Executors.newSingleThreadExecutor()
    private val recognizer by lazy { com.google.mlkit.vision.text.TextRecognition.getClient(com.google.mlkit.vision.text.latin.TextRecognizerOptions.DEFAULT_OPTIONS) }

    private fun screenLines(): List<Line> {
        val key = screenSignature()
        if (key == ocrKey) return ocrLines
        val bmp = svc()?.screenshot() ?: return emptyList()
        val f = ocrThread.submit<List<Line>> {
            val t = com.google.android.gms.tasks.Tasks.await(recognizer.process(com.google.mlkit.vision.common.InputImage.fromBitmap(bmp, 0)), 4, java.util.concurrent.TimeUnit.SECONDS)
            t.textBlocks.flatMap { b -> b.lines.mapNotNull { l -> l.boundingBox?.let { Line(l.text.trim(), it) } } }
        }
        val lines = try { f.get(5, java.util.concurrent.TimeUnit.SECONDS) } catch (e: Exception) { android.util.Log.w("StashrLinkedIn", "text recognition failed: ${e.message}"); emptyList() }
        bmp.recycle()
        ocrKey = key; ocrLines = lines
        return lines
    }

    /** The label drawn on or just above a text box (its own value, counters and errors left out), or "". */
    fun ocrLabel(r: Rect, value: String): String {
        // A filled box shows its label on its top edge; an empty one inside it. Text deeper inside a filled box is its value, never the label.
        val v = value.lowercase().replace(Regex("\\s+"), " ").trim()
        val lines = screenLines().filter { l ->
            val c = l.box.centerY()
            val t = l.text.lowercase().replace(Regex("\\s+"), " ").trim()
            val band = if (v.isEmpty()) c >= r.top - 30 && c <= r.bottom - 4 else c >= r.top - 30 && c <= r.top + minOf(r.height() * 0.45f, 50f)
            l.box.left >= r.left - 12 && l.box.left < r.right && band && t.isNotEmpty() && !(v.isNotEmpty() && (v.contains(t) || t.contains(v))) &&
                !NOT_A_LABEL.matches(l.text) && !l.text.contains("field is required", true)
        }.sortedBy { it.box.top }
        return lines.joinToString(" ") { it.text }.trim()
    }

    private val NOT_A_VALUE = Regex("^(select an option|select|choose( one)?|please select|dropdown( menu)?|expanded|collapsed|double tap.*)$", RegexOption.IGNORE_CASE)

    /** What a dropdown shows as chosen when its own text does not say: an inner text, else the text drawn inside it ("" = nothing). */
    fun shownValue(sp: AccessibilityNodeInfo, label: String): String {
        fun isValue(s: String): Boolean {
            val x = s.trim()
            return x.length >= 2 && !NOT_A_VALUE.matches(x) && !NOT_A_LABEL.matches(x) && !x.endsWith("*") &&
                !x.equals(label, true) && !sameLabel(x, label) && !label.startsWith(x, true)
        }
        all(sp).drop(1).flatMap { listOf(txt(it), desc(it)) }.firstOrNull { isValue(it) }?.let { return it.trim() }
        val r = bounds(sp)
        if (r.isEmpty) return ""
        return screenLines().filter { l -> val c = l.box.centerY(); c >= r.top && c <= r.bottom && l.box.left >= r.left - 12 && l.box.left < r.right && isValue(l.text) }
            .sortedBy { it.box.left }.joinToString(" ") { it.text.trim() }.trim()
    }

    /** One dropdown as the accessibility service sees it, for a failure report: its text, description and inner texts. */
    fun describe(n: AccessibilityNodeInfo?): String {
        if (n == null) return "(gone)"
        val kids = all(n).drop(1).map { "${it.className?.toString()?.substringAfterLast('.')}:${txt(it).take(40)}/${desc(it).take(40)}" }.filter { !it.endsWith(":/") }.take(6)
        return "${n.className?.toString()?.substringAfterLast('.')} text=“${txt(n).take(80)}” desc=“${desc(n).take(80)}” kids=$kids"
    }

    /** Two values that are the same apart from a misread character or two (a value read off the screen). */
    fun nearlySame(a: String, b: String): Boolean {
        val x = a.lowercase().replace(Regex("[^a-z0-9@+]"), ""); val y = b.lowercase().replace(Regex("[^a-z0-9@+]"), "")
        if (x.isEmpty() || y.isEmpty()) return false
        if (x == y) return true
        if (minOf(x.length, y.length) < 8 || kotlin.math.abs(x.length - y.length) > 2) return false
        val d = IntArray(y.length + 1) { it }
        for (i in 1..x.length) {
            var prev = d[0]; d[0] = i
            for (j in 1..y.length) { val tmp = d[j]; d[j] = minOf(d[j] + 1, d[j - 1] + 1, prev + if (x[i - 1] == y[j - 1]) 0 else 1); prev = tmp }
        }
        return d[y.length] <= 2
    }

    /** Two labels of the same box, read at different times (a label read off the screen can differ by a few characters). */
    fun sameLabel(a: String, b: String): Boolean {
        if (a == b) return true
        val x = a.lowercase().replace(Regex("[^a-z0-9]"), ""); val y = b.lowercase().replace(Regex("[^a-z0-9]"), "")
        // The same words, one possibly with a few more at the end (a "*", a trailing word): never just a shared beginning.
        if (x.isEmpty() || y.isEmpty()) return false
        if (x == y) return true
        val (short, long) = if (x.length <= y.length) Pair(x, y) else Pair(y, x)
        return short.length >= 8 && long.startsWith(short) && long.length - short.length <= 12
    }

    /** Text near a box that is never its question: a character counter ("0/200"), the page ("1/5 pages"), a percentage. */
    val NOT_A_LABEL = Regex("^\\d+\\s*/\\s*\\d+( pages?)?$|^\\d+% ?(complete)?$", RegexOption.IGNORE_CASE)

    class Field(val label: String, val kind: String, val options: List<String>, val required: Boolean, val value: String, val node: AccessibilityNodeInfo, val optionNodes: Map<String, AccessibilityNodeInfo> = emptyMap())

    /** "2/4 pages", "Review your application" or "" when no form is open. */
    fun formPage(nodes: List<AccessibilityNodeInfo> = everything()): String =
        nodes.map { txt(it) }.firstOrNull { PAGES.matches(it) } ?: if (anyText(REVIEW, nodes)) "Review" else ""

    fun formOpen(nodes: List<AccessibilityNodeInfo> = everything()) = nodes.any { txt(it).startsWith("Apply to ") } || formPage(nodes).isNotEmpty()

    /** The questions on the visible part of the current page. */
    fun fields(): List<Field> {
        val nodes = everything()
        val out = ArrayList<Field>()
        val labels = nodes.filter { it.className?.toString() == "android.widget.TextView" && txt(it).length > 1 }
        fun labelFor(question: String): Pair<String, Boolean> {
            val l = labels.firstOrNull { txt(it).removeSuffix("*").trim() == question || txt(it).startsWith(question) }
            val t = l?.let { txt(it) } ?: question
            return Pair(t.removeSuffix("*").trim(), t.endsWith("*"))
        }
        // Text boxes: the EditText inside the View described by the question.
        for (e in nodes.filter { it.className?.toString() == "android.widget.EditText" }) {
            // The box's own hint is its label on most Easy Apply pages ("Notice Period (Months)*", "First name"): it comes first.
            var p = e.parent; var q = e.hintText?.toString()?.trim().orEmpty(); var hops = 0
            while (p != null && hops < 3 && q.isEmpty()) { q = desc(p); p = p.parent; hops++ }
            if (q.isEmpty()) q = ocrLabel(bounds(e), txt(e))      // drawn but not exposed ("Notice Period (Months)*"): read off the screen
            if (q.isEmpty()) {   // a plain field ("Mobile phone number*"): the label just above it
                val r = bounds(e)
                q = labels.filter { val b = bounds(it); b.bottom <= r.top + 4 && r.top - b.bottom < 90 && !NOT_A_LABEL.matches(txt(it)) }.maxByOrNull { bounds(it).bottom }?.let { txt(it) }.orEmpty()
            }
            if (q.isEmpty()) continue
            val (label, req) = labelFor(q.removeSuffix("*").trim())
            out.add(Field(label, if (NUMERIC.containsMatchIn(label)) "number" else "text", emptyList(), req || q.endsWith("*"), txt(e), e))
        }
        // Radio rows and check boxes: checkable rows grouped by the question in their content description.
        val groups = LinkedHashMap<String, MutableList<AccessibilityNodeInfo>>()
        val checkRows = nodes.filter { it.isCheckable }
        val inRows = checkRows.flatMap { all(it) }.toSet()
        for (row in checkRows) {          // a row LinkedIn already selected is not clickable any more, so clickable is not required
            val inner = all(row)
            // The question: the description inside the row, else the text just above the row (a lone "Please check this box*" box,
            // or a list of check boxes under one question); never the text of another row.
            val q = inner.map { desc(it) }.firstOrNull { it.isNotEmpty() } ?: run {
                val r = bounds(row)
                labels.filter { it !in inRows && !NOT_A_LABEL.matches(txt(it)) && !txt(it).startsWith("Apply to ") && bounds(it).bottom <= r.top + 6 && r.top - bounds(it).bottom < 140 }
                    .maxByOrNull { bounds(it).bottom }?.let { txt(it) }
            } ?: continue
            if (inner.none { txt(it).isNotEmpty() }) continue          // the resume picker (file rows) is not a question
            if (inner.any { Regex("^Follow .+ to stay up to date", RegexOption.IGNORE_CASE).containsMatchIn(txt(it)) }) continue   // the review page's "Follow <company>" box: LinkedIn's default stays
            groups.getOrPut(q) { ArrayList() }.add(row)
        }
        for ((q, rows) in groups) {
            val opts = LinkedHashMap<String, AccessibilityNodeInfo>()
            var value = ""; var box = false
            for (r in rows) {
                val inner = all(r)
                val o = inner.map { txt(it) }.firstOrNull { it.isNotEmpty() } ?: continue
                opts[o] = r
                if (r.isChecked || inner.any { it.viewIdResourceName?.contains("checked") == true && it.viewIdResourceName?.contains("unchecked") == false }) value = if (value.isEmpty()) o else "$value, $o"
                if (inner.any { it.viewIdResourceName?.contains("checkbox") == true }) box = true
            }
            val (label, req) = labelFor(q)
            val yesNo = opts.keys.any { Regex("^(yes|no)$", RegexOption.IGNORE_CASE).matches(it) }
            // Radio rows hold a RadioButton; check-box rows (Agoda's "Which languages…") hold none and say nothing else about it.
            if (!box && rows.size > 1 && rows.none { r -> all(r).any { it.className?.toString() == "android.widget.RadioButton" } } && !yesNo) box = true
            val kind = when {
                (box || !yesNo) && opts.size == 1 -> "check"
                box && opts.size > 1 -> "multi"          // several check boxes under one question: any number can be ticked
                else -> "choice"
            }
            out.add(Field(label, kind, opts.keys.toList(), req, value, rows.first(), opts))
        }
        // Dropdowns: "value. Label *" (the options are read when the dropdown is opened, see LinkedInRunner).
        for (sp in nodes.filter { it.className?.toString() == "android.widget.Spinner" }) {
            // "India. In which country…? *" when chosen; "Select an option. Label" or "Label *. Select an option" when not. A chosen
            // value is short and comes first, so the text is cut at the FIRST ". " (a long question has sentences of its own).
            var t = txt(sp).ifEmpty { desc(sp) }.trim()
            var value = ""
            val label: String
            var chosen = true      // false: the dropdown says itself that nothing is chosen
            if (t.endsWith(". Select an option", true)) { label = t.dropLast(". Select an option".length).trim(); chosen = false }
            else if (t.startsWith("Select an option. ", true)) { label = t.drop("Select an option. ".length).trim(); chosen = false }
            else {
                val cut = t.indexOf(". ")
                // "Label *. value" (the label first, marked required) as well as "value. Label *".
                if (cut in 1..120 && t.substring(0, cut).trim().endsWith("*")) { label = t.substring(0, cut).trim(); value = t.substring(cut + 2).trim() }
                else if (cut in 1..80) { value = t.substring(0, cut).trim(); label = t.substring(cut + 2).trim() } else label = t
            }
            // LinkedIn 4.1.1283 (11 Dec 2026) no longer puts the chosen value in the dropdown's own text: the email and the phone
            // country code it fills in by itself were read as empty, so every form stopped on "Email address". The value is then read
            // from the dropdown's inner text, else from what is drawn inside it on the screen.
            if (value.isEmpty() && chosen) value = shownValue(sp, label.removeSuffix("*").trim())
            out.add(Field(label.removeSuffix("*").trim(), "select", emptyList(), label.endsWith("*"), value, sp))
        }
        return out.filter { it.label.isNotEmpty() }
    }

    /** The form's main button: Submit, Review or Next (in that order). */
    fun primaryButton(): Pair<String, AccessibilityNodeInfo>? {
        val nodes = everything()
        for (re in listOf(SUBMIT, Regex("Review"), Regex("Next"), Regex("Continue"))) {
            val n = nodes.firstOrNull { re.matches(txt(it)) || re.matches(desc(it)) } ?: continue
            return Pair(txt(n).ifEmpty { desc(n) }, n)
        }
        return null
    }

    /** What the form says is wrong after a press ("Enter a whole number between 0 and 99"...), or "". */
    fun formError(): String = everything().map { txt(it) }.firstOrNull { ERROR.containsMatchIn(it) }.orEmpty()

    private val DISMISS = Regex("Dismiss (.+) job")
    val PAGES = Regex("\\d+/\\d+ pages")
    val REVIEW = Regex("Review your application", RegexOption.IGNORE_CASE)
    val SUBMIT = Regex("Submit( application)?", RegexOption.IGNORE_CASE)
    val SENT = Regex("application (was )?sent|your application was sent|applied \\d|you applied|application submitted", RegexOption.IGNORE_CASE)
    private val NUMERIC = Regex("how many|years|number of|ctc|salary|notice period|in days|percentage|cgpa|gpa|lpa|lakh|rating|scale of", RegexOption.IGNORE_CASE)
    private val ERROR = Regex("enter a (valid|whole|decimal)|please (enter|make|select)|is required|required field|must be|invalid", RegexOption.IGNORE_CASE)
}
