package com.tanush.stashr.hub.whatsapp

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.graphics.Rect
import android.util.Log
import android.os.Handler
import android.os.Looper
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/**
 * Looks at WhatsApp only while [WhatsAppSender] has a message waiting: taps the group in the share list (scrolling,
 * then searching if it is not visible) and presses Send. It never reads or stores anything else.
 */
class WhatsAppAccessibility : AccessibilityService() {
    private val main = Handler(Looper.getMainLooper())
    private var lastAttempt = 0L

    override fun onServiceConnected() { instance = this; watchScope(); com.tanush.stashr.hub.ui.JarvisBubble.attach(this) }

    /** Back, Home, Recents (the floating Jarvis's "go back", "home"). */
    fun global(action: Int): Boolean = performGlobalAction(action)

    /** The window of the app in front (never Jarvis's own bubble, which can't take focus). */
    fun activeRoot(): AccessibilityNodeInfo? = try { rootInActiveWindow } catch (e: Exception) { null }

    /** Which app is in front: the floating Jarvis shows over other apps and works in them (core/ScreenAgent.kt). */
    private fun noteFront(e: AccessibilityEvent) {
        if (e.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
        val active = try { rootInActiveWindow?.packageName?.toString() } catch (_: Exception) { null }
        val pkg = active ?: e.packageName?.toString()
        if (com.tanush.stashr.hub.core.FrontApp.seen(pkg)) com.tanush.stashr.hub.ui.JarvisBubble.onFront()
    }

    /**
     * Which apps this service hears from: only WhatsApp, LinkedIn and Naukri (as in the XML) unless a tablet PIN is set; with a
     * PIN, every app's window changes too, so one opened by a person while locked is covered by the PIN (core/PinGate.kt).
     */
    fun watchScope() {
        try {
            val info = serviceInfo ?: return
            // Every app: the PIN guard and the floating Jarvis bubble (it controls whatever app is in front) need to see them all.
            info.packageNames = null
            serviceInfo = info
        } catch (e: Exception) { Log.w("StashrPin", "could not change the watched apps: ${e.message}") }
    }

    private var lastGuard = 0L
    /** A person opened another app while the tablet is locked: Jarvis comes back with the PIN pad. */
    private fun guard(e: AccessibilityEvent) {
        if (e.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
        val pkg = e.packageName?.toString()
        if (!com.tanush.stashr.hub.core.PinGate.mustGuard(this, pkg)) return
        val now = System.currentTimeMillis()
        if (now - lastGuard < 1200) return
        lastGuard = now
        Log.i("StashrPin", "locked: covering $pkg with the PIN")
        try {
            startActivity(android.content.Intent(this, com.tanush.stashr.hub.ui.JarvisActivity::class.java)
                .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK or android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP or android.content.Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
                .putExtra(com.tanush.stashr.hub.ui.JarvisActivity.EXTRA_PIN, true))
        } catch (ex: Exception) { performGlobalAction(GLOBAL_ACTION_HOME) }
    }
    override fun onUnbind(intent: android.content.Intent?): Boolean { if (instance === this) { instance = null; com.tanush.stashr.hub.ui.JarvisBubble.detach() }; return super.onUnbind(intent) }
    override fun onInterrupt() {}
    override fun onDestroy() { if (instance === this) { instance = null; com.tanush.stashr.hub.ui.JarvisBubble.detach() }; super.onDestroy() }

    override fun onAccessibilityEvent(e: AccessibilityEvent?) {
        if (e != null) { noteFront(e); guard(e) }
        if (WhatsAppSender.job != null || WaLeadSender.job != null) poke()
    }

    /** Called by events and by the sender's 500 ms loop; one attempt at a time, at most every 250 ms. */
    fun poke() { main.post { attempt() } }

    private fun attempt() {
        WaLeadSender.job?.let { wj -> if (!wj.done && wj.error == null) { waStep(wj); return } }
        val job = WhatsAppSender.job ?: return
        if (job.done || job.error != null) return
        val now = System.currentTimeMillis()
        if (now - lastAttempt < 250) return
        lastAttempt = now
        val root = rootInActiveWindow ?: return
        try {
            val pkg = root.packageName?.toString() ?: return
            if (pkg != "com.whatsapp" && pkg != "com.whatsapp.w4b") return
            if (!job.picked) pickGroup(root, job) else pressSend(root, job)
        } finally { try { root.recycle() } catch (e: Exception) { } }
    }

    /** Hides the on-screen keyboard while a number send runs, so it cannot cover or change WhatsApp's screens. */
    fun hideKeyboard(hidden: Boolean) {
        try { softKeyboardController.showMode = if (hidden) AccessibilityService.SHOW_MODE_HIDDEN else AccessibilityService.SHOW_MODE_AUTO }
        catch (e: Throwable) { Log.w(TAG, "keyboard mode failed: ${e.message}") }
    }

    /** The view ids on a window, in tree order (only ids, never any text): what a failure reports so the steps can be tuned. */
    private fun idsOn(n: AccessibilityNodeInfo?, out: MutableList<String?> = ArrayList(), depth: Int = 0): List<String?> {
        if (n == null || depth > 40 || out.size > 200) return out
        out.add(n.viewIdResourceName)
        for (i in 0 until n.childCount) idsOn(n.getChild(i), out, depth + 1)
        return out
    }

    /** True when any text or description on the screen matches the pattern. */
    private fun hasText(n: AccessibilityNodeInfo?, re: Regex, depth: Int = 0): Boolean {
        if (n == null || depth > 30) return false
        if (n.isEditable) return false                                   // never look inside what is being typed
        if (re.containsMatchIn((n.text?.toString() ?: "") + " " + (n.contentDescription?.toString() ?: ""))) return true
        for (i in 0 until n.childCount) if (hasText(n.getChild(i), re, depth + 1)) return true
        return false
    }

    /** The root of the first on-screen window of this package (WhatsApp can show the chat list and the chat as two windows). */
    private fun windowRoot(pkg: String): AccessibilityNodeInfo? {
        for (w in windows) { val r = w.root ?: continue; if (r.packageName?.toString() == pkg) return r }
        return null
    }

    /** The first node with this id in any window of the WhatsApp (Business or normal) this job runs in. */
    private fun findAcross(pkg: String, id: String): AccessibilityNodeInfo? = findAllAcross(pkg, id).firstOrNull()

    private fun findAllAcross(pkg: String, id: String): List<AccessibilityNodeInfo> {
        val out = ArrayList<AccessibilityNodeInfo>()
        for (w in windows) {
            val r = w.root ?: continue
            if (r.packageName?.toString() != pkg) continue
            out.addAll(r.findAccessibilityNodeInfosByViewId("$pkg:id/$id").orEmpty())
        }
        return out
    }

    /**
     * One step of a number send. With an attachment: wait for the chat to open (so the number is valid), ask the sender to share this
     * message's own private file into it, press the preview's Send, then wait for the chat to come back. Without a picture: the
     * composer's Send. A number WhatsApp says is invalid ends the job at once.
     */
    private fun waStep(j: WaLeadSender.Job) {
        val now = System.currentTimeMillis()
        windowRoot("com.google.android.permissioncontroller")?.let { perm ->
            perm.findAccessibilityNodeInfosByText("Allow").orEmpty().firstOrNull()?.let { if (clickUp(it)) j.stageAt = now }
            return
        }
        val root = windowRoot(j.pkg) ?: run { j.seen = ""; return }
        j.seen = WaImage.shortIds(idsOn(root)).joinToString(",")
        if (j.clicks == 0 && j.stage == 0) {
            // "The phone number +91 ... isn't on WhatsApp." (WhatsApp may use a curly apostrophe, so match any character there).
            // Only when no chat is open: the typed message itself (the composer) can contain those words, e.g. a report.
            if (findAcross(j.pkg, "input_attach_button") == null && hasText(root, NOT_ON_WA)) {
                var closed = false
                for (w in listOf("Cancel", "OK")) {
                    if (closed) break
                    val b = root.findAccessibilityNodeInfosByText(w).orEmpty().firstOrNull { it.isClickable || it.parent?.isClickable == true }
                    if (b != null) { clickUp(b); closed = true }
                }
                j.error = "That number is not on WhatsApp"
                return
            }
        }
        if (now - j.stageAt < 900) return
        Log.d(TAG, "wa stage=${j.stage} attachment=${j.withAttachment}")
        when (j.stage) {
            0 -> if (j.withImage) {
                // The chat is open: the sender shares the picture file into it (never "the newest photo" of the gallery).
                if (findAcross(j.pkg, "input_attach_button") == null) return
                j.shareWanted = true; j.stage = 3; j.stageAt = now
            } else {
                val send = findAcross(j.pkg, "send") ?: return
                if (clickUp(send)) { j.clicks++; j.lastClick = now; j.stage = 4; j.stageAt = now }
            }
            3 -> {
                if (!j.shared) return
                val b = findAcross(j.pkg, "send_media_btn") ?: findAcross(j.pkg, "send") ?: return
                if (clickUp(b)) { j.clicks++; j.lastClick = now; j.stage = 4; j.stageAt = now }
            }
            4 -> {
                val chat = findAcross(j.pkg, "input_attach_button") != null
                val busy = findAcross(j.pkg, "send_media_btn") != null || findAcross(j.pkg, "send") != null
                if (chat && !busy && now - j.stageAt > 2_000) {
                    if (j.archive) { j.stage = 5; j.stageAt = now; j.archiveStart = now; j.deadline = maxOf(j.deadline, now + 30_000) } else j.done = true
                }
            }
            5, 6 -> archiveStep(j, now)
        }
    }

    /** True when the chat list is on screen (the rows' name views exist). */
    private fun listRows(j: WaLeadSender.Job) = findAllAcross(j.pkg, "conversations_row_contact_name")

    private fun giveUpArchive(j: WaLeadSender.Job, why: String) {
        Log.w(TAG, "archive: $why")
        j.archiveNote = "not archived: $why"
        if (findAcross(j.pkg, "action_mode_close_button") != null || findAcross(j.pkg, "action_mode_bar") != null) performGlobalAction(GLOBAL_ACTION_BACK)
        j.done = true
    }

    /**
     * Archives the chat just messaged (normal WhatsApp only). Stage 5: get to the chat list (Back if only the chat is on screen), find the
     * row of this number (or, for a saved contact, the newest unpinned row) and long-press it. Stage 6: press the toolbar's Archive.
     * A message that is already out never fails because of this: a problem is only noted.
     */
    private fun archiveStep(j: WaLeadSender.Job, now: Long) {
        if (now - j.archiveStart > 25_000) { giveUpArchive(j, "timed out at step ${j.stage}"); return }
        if (j.stage == 5) {
            val rows = listRows(j)
            if (rows.isEmpty()) { performGlobalAction(GLOBAL_ACTION_BACK); j.stageAt = now; return }
            val digits = j.phone.takeLast(10)
            val row = rows.firstOrNull { (it.text?.toString() ?: "").filter { c -> c.isDigit() }.endsWith(digits) }
                ?: rows.firstOrNull { r -> var p: AccessibilityNodeInfo? = r; var pinned = false; var hops = 0
                    while (p != null && hops < 4 && !pinned) { pinned = (p.findAccessibilityNodeInfosByViewId("${j.pkg}:id/pin_indicator").orEmpty().isNotEmpty()); p = p.parent; hops++ }
                    !pinned }
            if (row == null) { giveUpArchive(j, "chat row not found"); return }
            var cur: AccessibilityNodeInfo? = row; var hops = 0; var did = false
            while (cur != null && hops < 6) { if (cur.isLongClickable && cur.performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK)) { did = true; break }; cur = cur.parent; hops++ }
            if (!did) { giveUpArchive(j, "could not select the chat"); return }
            j.stage = 6; j.stageAt = now
        } else {
            val btn = findAllAcross(j.pkg, "menuitem_conversations_archive").firstOrNull()
                ?: windows.asSequence().mapNotNull { it.root }.filter { it.packageName?.toString() == j.pkg }
                    .flatMap { r -> r.findAccessibilityNodeInfosByText("Archive").orEmpty().asSequence() }
                    .firstOrNull { (it.contentDescription?.toString() ?: it.text?.toString() ?: "").startsWith("Archive") && !it.text.toString().equals("Archived", true) && it.text?.toString() != "Archived" }
            if (btn == null) { if (now - j.stageAt > 4_000) giveUpArchive(j, "no Archive button"); return }
            if (clickUp(btn)) { j.archiveNote = "archived"; j.stage = 7; j.stageAt = now; j.done = true } else giveUpArchive(j, "Archive was not pressable")
        }
    }

    private fun pickGroup(root: AccessibilityNodeInfo, job: WhatsAppSender.Job) {
        val hit = root.findAccessibilityNodeInfosByText(job.group).orEmpty().firstOrNull { !it.isEditable && it.className?.toString()?.contains("EditText") != true }
        if (hit != null && clickUp(hit)) { Log.d(TAG, "group row pressed"); job.picked = true; job.pickedAt = System.currentTimeMillis(); return }
        // Not visible: scroll a few times, then use the search box.
        if (job.scrolls < 5) {
            job.scrolls++
            val list = firstScrollable(root)
            if (list != null && list.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) return
            job.scrolls = 5
        }
        if (!job.searched) {
            val s = root.findAccessibilityNodeInfosByText("Search").orEmpty().firstOrNull { it.contentDescription?.toString().equals("Search", true) && !it.isEditable }
            if (s != null && clickUp(s)) job.searched = true else job.misses++
        } else if (!job.typed) {
            val edit = findEditable(root)
            if (edit != null) {
                val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, job.group) }
                if (edit.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) job.typed = true
            } else job.misses++
        } else job.misses++
        if (job.misses > 12 || (job.typed && ++job.misses > 12)) job.error = "Group not found"
    }

    /**
     * WhatsApp's share flow can have two Send steps (a bar under the chosen chat, then the preview with the text), so one
     * click is not "sent". After a click it waits 1.5 s for the next screen; the message counts as sent once no Send button
     * has shown for 2.5 s after at least one click. The same button is never pressed twice within 1.5 s.
     */
    private fun pressSend(root: AccessibilityNodeInfo, job: WhatsAppSender.Job) {
        val now = System.currentTimeMillis()
        if (job.clicks > 0 && now - job.lastClick < 1_500) return
        val btn = findSendButton(root)
        if (btn != null) {
            if (clickUp(btn)) { job.clicks++; job.lastClick = now; job.misses = 0 }
            return
        }
        if (job.clicks > 0) { if (now - job.lastClick > 2_500) job.done = true }
        else if (now - job.pickedAt > 4_000) {
            // The group press did not lead to a Send button: choose the group again, a few times at most.
            if (++job.repicks > 3) job.error = "Could not select the group in WhatsApp"
            else { job.picked = false; job.pickedAt = 0 }
        }
    }

    private fun findSendButton(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        for (id in SEND_IDS) root.findAccessibilityNodeInfosByViewId(id).orEmpty().firstOrNull { it.isVisibleToUser }?.let { return it }
        for (w in SEND) {
            val n = root.findAccessibilityNodeInfosByText(w).orEmpty().firstOrNull {
                it.isVisibleToUser && !it.isEditable && (it.text?.toString().equals(w, true) || it.contentDescription?.toString().equals(w, true))
            }
            if (n != null) return n
        }
        return null
    }

    /* ---- used by the LinkedIn runner (com.tanush.stashr.hub.linkedin), which drives LinkedIn through this same service ---- */

    /** The root of the first on-screen window of this package, or null. */
    fun rootOf(pkg: String): AccessibilityNodeInfo? = windowRoot(pkg)
    /** Every on-screen window root (LinkedIn shows dropdowns and dialogs as windows of their own). */
    fun allRoots(): List<AccessibilityNodeInfo> = try { windows.mapNotNull { it.root } } catch (e: Exception) { emptyList() }
    /** Presses a node (its nearest clickable parent, else a tap on its middle). */
    fun press(n: AccessibilityNodeInfo): Boolean = clickUp(n)
    /** Taps the middle of a node, whatever it says it supports. */
    fun tapNode(n: AccessibilityNodeInfo): Boolean = tap(n)
    /** A finger drag on the screen (scrolling a list that does not expose a scroll action). */
    fun swipe(x1: Float, y1: Float, x2: Float, y2: Float, ms: Long = 450): Boolean {
        val path = Path().apply { moveTo(x1, y1); lineTo(x2, y2) }
        return dispatchGesture(GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, ms)).build(), null, null)
    }
    fun back(): Boolean = performGlobalAction(GLOBAL_ACTION_BACK)

    private val shotExecutor = java.util.concurrent.Executors.newSingleThreadExecutor()
    /** A screenshot of the screen as a normal bitmap (Android 11+), or null. Waits at most 3 seconds. Never call it in a tight loop. */
    fun screenshot(): android.graphics.Bitmap? {
        if (android.os.Build.VERSION.SDK_INT < 30) return null
        val latch = java.util.concurrent.CountDownLatch(1)
        var out: android.graphics.Bitmap? = null
        try {
            takeScreenshot(android.view.Display.DEFAULT_DISPLAY, shotExecutor, object : TakeScreenshotCallback {
                override fun onSuccess(r: ScreenshotResult) {
                    try {
                        val hw = android.graphics.Bitmap.wrapHardwareBuffer(r.hardwareBuffer, r.colorSpace)
                        out = hw?.copy(android.graphics.Bitmap.Config.ARGB_8888, false)
                        hw?.recycle()
                    } catch (e: Exception) { Log.w(TAG, "screenshot copy failed: ${e.message}") }
                    finally { r.hardwareBuffer.close(); latch.countDown() }
                }
                override fun onFailure(code: Int) { Log.w(TAG, "screenshot failed: $code"); latch.countDown() }
            })
            latch.await(3, java.util.concurrent.TimeUnit.SECONDS)
        } catch (e: Exception) { Log.w(TAG, "screenshot: ${e.message}") }
        return out
    }

    /** Presses the nearest clickable parent; when none is exposed (WhatsApp's newer lists), taps the middle of the view itself. */
    private fun clickUp(n: AccessibilityNodeInfo): Boolean {
        var cur: AccessibilityNodeInfo? = n
        var hops = 0
        while (cur != null && hops < 7) {
            if (cur.isClickable && cur.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true
            cur = cur.parent; hops++
        }
        return tap(n)
    }

    private fun tap(n: AccessibilityNodeInfo): Boolean {
        val r = Rect(); n.getBoundsInScreen(r)
        if (r.isEmpty) return false
        val path = Path().apply { moveTo(r.exactCenterX(), r.exactCenterY()) }
        val ok = dispatchGesture(GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, 80)).build(), null, null)
        Log.d(TAG, "tap at ${r.centerX()},${r.centerY()} dispatched=$ok")
        return ok
    }

    private fun firstScrollable(n: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (n.isScrollable) return n
        for (i in 0 until n.childCount) { val c = n.getChild(i) ?: continue; firstScrollable(c)?.let { return it } }
        return null
    }

    private fun findEditable(n: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (n.isEditable) return n
        for (i in 0 until n.childCount) { val c = n.getChild(i) ?: continue; findEditable(c)?.let { return it } }
        return null
    }

    companion object {
        @Volatile var instance: WhatsAppAccessibility? = null
        private const val TAG = "StashrWA"
        private val NOT_ON_WA = Regex("isn.t on WhatsApp|is not on WhatsApp|not on WhatsApp|phone number .*invalid|url is invalid", RegexOption.IGNORE_CASE)
        private val SEND = listOf("Send", "भेजें", "Enviar", "Envoyer")
        private val SEND_IDS = listOf("com.whatsapp:id/send", "com.whatsapp.w4b:id/send")
    }
}
