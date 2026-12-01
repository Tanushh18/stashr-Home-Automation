package com.tanush.stashr.hub.formagent

import android.content.Context
import android.content.Intent
import android.graphics.Rect
import android.os.Bundle
import android.os.PowerManager
import android.view.accessibility.AccessibilityNodeInfo
import com.tanush.stashr.hub.core.Api
import com.tanush.stashr.hub.core.ScreenGuard
import com.tanush.stashr.hub.core.TabletLock
import com.tanush.stashr.hub.whatsapp.AccessibilityHeal
import com.tanush.stashr.hub.whatsapp.WaLeadSender
import com.tanush.stashr.hub.whatsapp.WhatsAppAccessibility
import com.tanush.stashr.hub.whatsapp.WhatsAppSender
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject

/**
 * Accessibility-first demo runner. Only the local Accessibility text tree is passed to Qwen3 on
 * this tablet. It captures no screenshots and sends no screen content to any cloud model.
 */
object VisualFormRunner {
    private const val MAX_STEPS = 28
    private const val RUN_MS = 12 * 60_000L
    private const val PROVIDER = "on-device"
    private const val MODEL = "Qwen3-0.6B INT4"
    private val demoAnswers = mapOf(
        "fullName" to "Demo Candidate",
        "email" to "demo.candidate@example.test",
        "phone" to "9999900000",
        "experience" to "2",
        "location" to "Gurugram"
    )

    private data class Snapshot(val nodes: List<AccessibilityNodeInfo>, val elements: JSONArray)

    suspend fun run(ctx: Context, args: JSONObject, api: Api): String {
        val runId = args.optString("runId")
        require(runId.matches(Regex("^[a-f0-9]{24}$"))) { "Invalid visual test id." }
        suspend fun report(status: String, step: Int, message: String): JSONObject =
            sendEvent(api, runId, status, step, message, PROVIDER, MODEL)
        suspend fun failBeforeLock(message: String): Nothing {
            try { sendEvent(api, runId, "failed", 0, message, PROVIDER, MODEL) } catch (_: Exception) { }
            throw IllegalStateException(message)
        }

        if (!AccessibilityHeal.ensure(ctx)) failBeforeLock("Turn on Stashr Hub in Accessibility settings first.")
        if (WaLeadSender.isBusy() || WhatsAppSender.job?.done == false) failBeforeLock("WhatsApp is using the tablet screen.")
        if (!TabletLock.tryLinkedIn(false)) failBeforeLock("The tablet screen is already in use.")

        val wasOff = ScreenGuard.wasOff(ctx)
        val wake = (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(
            PowerManager.FULL_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE,
            "stashr:local-form-test"
        )
        val qwen = OnDeviceQwen(ctx)
        var step = 0
        var waits = 0
        try {
            wake.acquire(RUN_MS + 30_000)
            val opening = report("opening", 0, "Preparing the local model. No screenshots or form data are sent to a cloud model.")
            if (opening.optBoolean("cancelled")) return "cancelled: Test cancelled."
            val backend = qwen.prepare { progress ->
                val event = report("opening", 0, progress)
                if (event.optBoolean("cancelled")) throw IllegalStateException("Local model setup was cancelled.")
            }
            report("opening", 0, "$MODEL ready on $backend. Opening the owned demo form.")
            ctx.startActivity(Intent(ctx, FormTestActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP))
            delay(1300)

            return withTimeout(RUN_MS) {
                while (step < MAX_STEPS) {
                    if (TabletLock.whatsappWants() || WaLeadSender.isBusy() || WhatsAppSender.job?.done == false) {
                        report("failed", step, "Stopped because WhatsApp needs the tablet screen.")
                        return@withTimeout "Stopped: WhatsApp needs the tablet screen."
                    }
                    val screen = snapshot(ctx) ?: error("Could not read the demo form through Android Accessibility.")
                    val observing = report("observing", step, "Read ${screen.nodes.size} Accessibility elements locally.")
                    if (observing.optBoolean("cancelled")) return@withTimeout "cancelled: Test cancelled."
                    val raw = qwen.generate(promptFor(screen.elements, step))
                    val action = validateAction(raw, screen.nodes)
                    if (TabletLock.whatsappWants() || WaLeadSender.isBusy() || WhatsAppSender.job?.done == false) {
                        report("failed", step, "Stopped before acting because WhatsApp needs the tablet screen.")
                        return@withTimeout "Stopped: WhatsApp needs the tablet screen."
                    }
                    val note = action.optString("reason", "Qwen chose ${action.optString("type")}.")
                    when (action.optString("type")) {
                        "fill" -> {
                            val node = screen.nodes[action.getInt("targetIndex")]
                            val value = action.getString("value")
                            val set = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value) }
                            node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
                            check(node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, set)) { "Android could not fill the demo field." }
                            delay(180)
                            node.refresh()
                            check(node.text?.toString() == value) { "The value did not stick in ${action.optString("valueKey")}; stopping safely." }
                            report("acting", step + 1, "Filled and verified ${action.getString("valueKey")}. $note")
                            waits = 0
                        }
                        "click" -> {
                            val node = screen.nodes[action.getInt("targetIndex")]
                            val service = WhatsAppAccessibility.instance ?: error("Stashr Hub Accessibility service disconnected.")
                            val pressed = service.press(node) || (node.parent?.let { service.press(it) } == true)
                            check(pressed) { "Android could not press the approved demo button." }
                            report("acting", step + 1, "Pressed ${action.optString("targetLabel")}. $note")
                            waits = 0
                        }
                        "toggle" -> {
                            val node = screen.nodes[action.getInt("targetIndex")]
                            val service = WhatsAppAccessibility.instance ?: error("Stashr Hub Accessibility service disconnected.")
                            if (!node.isChecked) {
                                val pressed = service.press(node) || (node.parent?.let { service.press(it) } == true)
                                check(pressed) { "Android could not select the approved demo option." }
                            }
                            report("acting", step + 1, "Selected ${action.optString("targetLabel")}. $note")
                            waits = 0
                        }
                        "scroll" -> {
                            val node = screen.nodes[action.getInt("targetIndex")]
                            val moved = node.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD) || swipe(node)
                            check(moved) { "The approved demo area could not be scrolled." }
                            report("acting", step + 1, "Scrolled the demo form. $note")
                            waits = 0
                        }
                        "wait" -> {
                            waits++
                            report("observing", step + 1, "Qwen was unsure; re-reading the text tree ($waits/3). $note")
                            if (waits >= 3) error("Qwen could not confidently interpret the screen after three reads.")
                            delay(700)
                        }
                        "complete" -> {
                            report("completed", step + 1, "Success message detected through Accessibility.")
                            return@withTimeout "completed: Demo form filled and verified with $MODEL on the tablet."
                        }
                    }
                    step++
                    delay(250)
                }
                error("The demo form exceeded the maximum number of safe steps.")
            }
        } catch (e: Exception) {
            try { report("failed", step, e.message ?: "Local form test failed.") } catch (_: Exception) { }
            throw e
        } finally {
            try { qwen.close() } catch (_: Exception) { }
            WhatsAppAccessibility.instance?.hideKeyboard(false)
            try { if (wake.isHeld) wake.release() } catch (_: Exception) { }
            try { ctx.startActivity(Intent(ctx, com.tanush.stashr.hub.ui.DashboardActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)) } catch (_: Exception) { }
            TabletLock.releaseLinkedIn()
            ScreenGuard.restore(ctx, wasOff)
        }
    }

    private suspend fun snapshot(ctx: Context): Snapshot? = withContext(Dispatchers.Default) {
        val service = WhatsAppAccessibility.instance ?: return@withContext null
        val roots = service.allRoots().filter { it.packageName?.toString() == ctx.packageName }
        if (roots.isEmpty()) return@withContext null
        val nodes = ArrayList<AccessibilityNodeInfo>()
        roots.forEach { collect(it, nodes, 0) }
        val visible = nodes.filter { it.isVisibleToUser }.take(120)
        if (visible.isEmpty()) return@withContext null
        val elements = JSONArray()
        visible.forEachIndexed { index, node ->
            val bounds = Rect()
            node.getBoundsInScreen(bounds)
            elements.put(JSONObject()
                .put("index", index)
                .put("text", node.text?.toString().orEmpty().take(120))
                .put("label", node.contentDescription?.toString().orEmpty().take(120))
                .put("hint", node.hintText?.toString().orEmpty().take(120))
                .put("viewId", node.viewIdResourceName.orEmpty().take(100))
                .put("className", node.className?.toString().orEmpty().take(80))
                .put("editable", node.isEditable)
                .put("clickable", node.isClickable)
                .put("checkable", node.isCheckable)
                .put("checked", node.isChecked)
                .put("scrollable", node.isScrollable)
                .put("bounds", JSONObject().put("left", bounds.left).put("top", bounds.top)
                    .put("right", bounds.right).put("bottom", bounds.bottom)))
        }
        Snapshot(visible, elements)
    }

    private fun collect(node: AccessibilityNodeInfo?, out: MutableList<AccessibilityNodeInfo>, depth: Int) {
        if (node == null || depth > 28 || out.size >= 180) return
        if (node.isVisibleToUser) out.add(node)
        for (i in 0 until node.childCount) collect(node.getChild(i), out, depth + 1)
    }

    private fun describe(node: AccessibilityNodeInfo): String {
        val parts = ArrayList<String>()
        var current: AccessibilityNodeInfo? = node
        var depth = 0
        while (current != null && depth++ < 3) {
            listOf(current.text?.toString(), current.contentDescription?.toString(), current.hintText?.toString(), current.viewIdResourceName)
                .filterNotNull().map { it.trim() }.filter { it.isNotEmpty() }.forEach { parts.add(it) }
            current = current.parent
        }
        return parts.distinct().joinToString(" ").take(260)
    }

    private fun promptFor(elements: JSONArray, step: Int): String = buildString {
        append("Choose one safe next action for the owned Stashr Hub demo form. It is not LinkedIn or another website.\n")
        append("Step: ").append(step).append("\n")
        append("Return strict JSON: {\"type\":\"fill|click|toggle|scroll|wait|complete\",\"targetIndex\":0,\"valueKey\":\"email\",\"confidence\":0.0,\"reason\":\"brief\"}.\n")
        append("Fill keys: fullName,email,phone,experience,location. Buttons: Continue, Review application, Submit test application, Start over. ")
        append("Options: Kotlin, Node.js, Remote, Hybrid, On-site. Use only supplied element indexes. ")
        append("Complete only if the success message is visible. If unsure return wait.\nAccessibility elements: ")
        append(elements.toString())
    }

    private fun validateAction(raw: String, nodes: List<AccessibilityNodeInfo>): JSONObject {
        val start = raw.indexOf('{')
        val end = raw.lastIndexOf('}')
        require(start >= 0 && end > start) { "Qwen did not return JSON." }
        val plan = JSONObject(raw.substring(start, end + 1))
        val type = plan.optString("type").lowercase()
        val confidence = plan.optDouble("confidence", 0.0)
        val reason = plan.optString("reason").take(160)
        if (type == "wait") return JSONObject().put("type", "wait").put("reason", reason)
        require(confidence >= 0.78) { "Qwen confidence was too low to act safely." }
        if (type == "complete") {
            require(nodes.any { describe(it).contains("Demo application submitted successfully", true) }) {
                "Completion refused: the demo success text is not visible."
            }
            return JSONObject().put("type", type).put("reason", reason)
        }
        require(type in setOf("fill", "click", "toggle", "scroll")) { "Unsupported Qwen action." }
        val index = plan.optInt("targetIndex", -1)
        require(index in nodes.indices) { "Qwen selected an invalid Accessibility element." }
        val node = nodes[index]
        val label = describe(node)
        when (type) {
            "fill" -> {
                val key = plan.optString("valueKey")
                val value = demoAnswers[key] ?: error("Unknown demo answer key.")
                require(node.isEditable) { "Qwen did not select an editable field." }
                val matches = when (key) {
                    "fullName" -> Regex("\\b(full name|your name|candidate name)\\b", RegexOption.IGNORE_CASE).containsMatchIn(label)
                    "email" -> Regex("\\b(e-?mail)\\b", RegexOption.IGNORE_CASE).containsMatchIn(label)
                    "phone" -> Regex("\\b(phone|mobile|telephone)\\b", RegexOption.IGNORE_CASE).containsMatchIn(label)
                    "experience" -> Regex("\\b(years? of experience|experience years|total experience)\\b", RegexOption.IGNORE_CASE).containsMatchIn(label)
                    "location" -> Regex("\\b(city|location|current city)\\b", RegexOption.IGNORE_CASE).containsMatchIn(label)
                    else -> false
                }
                require(matches) { "The answer key does not match the selected field label." }
                return JSONObject().put("type", type).put("targetIndex", index).put("valueKey", key)
                    .put("value", value).put("reason", reason)
            }
            "click" -> {
                val allowed = listOf("Continue", "Review application", "Submit test application", "Start over")
                val button = allowed.firstOrNull { label.contains(it, true) } ?: error("Button is outside the demo allow-list.")
                require(node.isClickable || node.parent?.isClickable == true) { "Selected demo button is not clickable." }
                return JSONObject().put("type", type).put("targetIndex", index).put("targetLabel", button).put("reason", reason)
            }
            "toggle" -> {
                val allowed = listOf("Kotlin", "Node.js", "Remote", "Hybrid", "On-site")
                val option = allowed.firstOrNull { label.contains(it, true) } ?: error("Option is outside the demo allow-list.")
                require(node.isCheckable || node.isClickable || node.parent?.isClickable == true) { "Selected demo option cannot be changed." }
                return JSONObject().put("type", type).put("targetIndex", index).put("targetLabel", option).put("reason", reason)
            }
            "scroll" -> {
                require(node.isScrollable) { "Selected element is not scrollable." }
                return JSONObject().put("type", type).put("targetIndex", index).put("reason", reason)
            }
        }
        error("Unsupported action.")
    }

    private fun swipe(node: AccessibilityNodeInfo): Boolean {
        val service = WhatsAppAccessibility.instance ?: return false
        val bounds = Rect()
        node.getBoundsInScreen(bounds)
        if (bounds.isEmpty) return false
        return service.swipe(bounds.exactCenterX(), bounds.bottom - 20f, bounds.exactCenterX(), bounds.top + 20f, 350)
    }

    private suspend fun sendEvent(
        api: Api, runId: String, status: String, step: Int, message: String,
        provider: String = PROVIDER, model: String = MODEL
    ): JSONObject = withContext(Dispatchers.IO) {
        api.post("/home/agent/visual-form-tests/event",
            JSONObject().put("runId", runId).put("status", status).put("step", step)
                .put("message", message.take(230)).put("provider", provider).put("model", model),
            timeoutMs = 15_000)
    }
}
