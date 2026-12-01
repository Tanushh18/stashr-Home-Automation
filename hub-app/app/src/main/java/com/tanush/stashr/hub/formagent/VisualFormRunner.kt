package com.tanush.stashr.hub.formagent

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Bundle
import android.os.PowerManager
import android.util.Base64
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
import java.io.ByteArrayOutputStream

/** The screenshot/Accessibility/vision/action loop for the owned Stashr demo form. */
object VisualFormRunner {
    private const val MAX_STEPS = 32
    private const val RUN_MS = 8 * 60_000L
    private const val TAG = "StashrVisualForm"

    private data class ScreenSnapshot(
        val nodes: List<AccessibilityNodeInfo>,
        val elements: JSONArray,
        val screenshot: String
    )

    suspend fun run(ctx: Context, args: JSONObject, api: Api): String {
        val runId = args.optString("runId")
        if (!runId.matches(Regex("^[a-f0-9]{24}$"))) throw IllegalArgumentException("Invalid visual test id")
        suspend fun failBeforeLock(message: String): Nothing {
            try { sendEvent(api, runId, "failed", 0, message) } catch (_: Exception) { }
            throw IllegalStateException(message)
        }
        if (android.os.Build.VERSION.SDK_INT < 30) failBeforeLock("Screenshot-based visual testing needs Android 11 or newer.")
        if (!AccessibilityHeal.ensure(ctx)) failBeforeLock("Turn on Stashr Hub in Accessibility settings first.")
        if (WaLeadSender.isBusy() || WhatsAppSender.job?.done == false) failBeforeLock("WhatsApp is using the tablet screen.")
        if (!TabletLock.tryLinkedIn(false)) failBeforeLock("The tablet screen is already in use.")

        val wasOff = ScreenGuard.wasOff(ctx)
        val wake = (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(
            PowerManager.FULL_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE,
            "stashr:visual-form"
        )
        var step = 0
        var waits = 0
        try {
            wake.acquire(RUN_MS + 20_000)
            val opening = sendEvent(api, runId, "opening", 0, "Opening the owned Stashr demo application.")
            if (opening.optBoolean("cancelled")) return "cancelled: You cancelled the test before it opened."
            ctx.startActivity(Intent(ctx, FormTestActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP))
            delay(1800)

            return withTimeout(RUN_MS) {
                while (step < MAX_STEPS) {
                    if (TabletLock.whatsappWants() || WaLeadSender.isBusy() || WhatsAppSender.job?.done == false) {
                        sendEvent(api, runId, "failed", step, "Stopped because WhatsApp needs the tablet screen.")
                        return@withTimeout "Visual form test paused for WhatsApp."
                    }
                    val snap = snapshot(ctx) ?: throw IllegalStateException("Could not capture the demo screen. Check Stashr Hub Accessibility permission.")
                    sendEvent(api, runId, "observing", step, "Captured screen " + (step + 1) + " and " + snap.nodes.size + " Accessibility elements.")
                    val body = JSONObject()
                        .put("runId", runId)
                        .put("step", step)
                        .put("mimeType", "image/jpeg")
                        .put("imageBase64", snap.screenshot)
                        .put("elements", snap.elements)
                    val response = withContext(Dispatchers.IO) {
                        api.post("/home/agent/visual-form-tests/observe", body, timeoutMs = 75_000)
                    }
                    if (response.optBoolean("cancelled")) {
                        return@withTimeout "Visual form test cancelled."
                    }
                    if (TabletLock.whatsappWants() || WaLeadSender.isBusy() || WhatsAppSender.job?.done == false) {
                        sendEvent(api, runId, "failed", step, "Stopped before acting because WhatsApp needs the tablet screen.")
                        return@withTimeout "Visual form test paused for WhatsApp."
                    }
                    val action = response.optJSONObject("action") ?: throw IllegalStateException("The vision service returned no action.")
                    val type = action.optString("type")
                    val note = action.optString("reason", "Model selected " + type)
                    when (type) {
                        "fill" -> {
                            val index = action.optInt("targetIndex", -1)
                            val node = snap.nodes.getOrNull(index) ?: throw IllegalStateException("Vision selected a field that is no longer on screen.")
                            if (!node.isEditable) throw IllegalStateException("Selected screen element is not an editable field.")
                            val value = action.optString("value")
                            if (value.isBlank()) throw IllegalStateException("The approved demo value was empty.")
                            val set = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value) }
                            node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
                            val ok = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, set)
                            if (!ok) throw IllegalStateException("Android could not fill the selected demo field.")
                            sendEvent(api, runId, "acting", step + 1, "Filled " + action.optString("valueKey") + ". " + note)
                            waits = 0
                        }
                        "click" -> {
                            val index = action.optInt("targetIndex", -1)
                            val node = snap.nodes.getOrNull(index) ?: throw IllegalStateException("Selected button is no longer on screen.")
                            val service = WhatsAppAccessibility.instance ?: throw IllegalStateException("Stashr Hub Accessibility service disconnected.")
                            if (!service.press(node)) throw IllegalStateException("Android could not press the selected demo button.")
                            sendEvent(api, runId, "acting", step + 1, "Pressed " + actionLabel(node) + ". " + note)
                            waits = 0
                        }
                        "toggle" -> {
                            val index = action.optInt("targetIndex", -1)
                            val node = snap.nodes.getOrNull(index) ?: throw IllegalStateException("Selected option is no longer on screen.")
                            if (!node.isCheckable) throw IllegalStateException("Selected option is not checkable.")
                            val service = WhatsAppAccessibility.instance ?: throw IllegalStateException("Stashr Hub Accessibility service disconnected.")
                            if (!node.isChecked && !service.press(node)) throw IllegalStateException("Android could not select the demo option.")
                            sendEvent(api, runId, "acting", step + 1, "Selected " + actionLabel(node) + ". " + note)
                            waits = 0
                        }
                        "scroll" -> {
                            val index = action.optInt("targetIndex", -1)
                            val node = snap.nodes.getOrNull(index) ?: throw IllegalStateException("Selected scroll area is no longer on screen.")
                            val moved = node.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD) || swipe(node)
                            if (!moved) throw IllegalStateException("The selected demo area could not be scrolled.")
                            sendEvent(api, runId, "acting", step + 1, "Scrolled the form. " + note)
                            waits = 0
                        }
                        "wait", "unknown" -> {
                            waits += 1
                            sendEvent(api, runId, "observing", step + 1, "Waiting for a clearer screen. " + note)
                            if (waits >= 3) throw IllegalStateException("Vision was unsure on three consecutive observations: " + note)
                            delay(1200)
                        }
                        "complete" -> {
                            sendEvent(api, runId, "completed", step + 1, "Demo success screen verified.")
                            return@withTimeout "completed: Demo form filled and verified successfully."
                        }
                        else -> throw IllegalStateException("Unsupported visual action: " + type)
                    }
                    step += 1
                    delay(650)
                }
                throw IllegalStateException("The demo form exceeded the maximum number of visual steps.")
            }
        } catch (e: Exception) {
            try { sendEvent(api, runId, "failed", step, e.message ?: "Visual form test failed.") } catch (_: Exception) { }
            throw e
        } finally {
            WhatsAppAccessibility.instance?.hideKeyboard(false)
            try { if (wake.isHeld) wake.release() } catch (_: Exception) { }
            try { ctx.startActivity(Intent(ctx, com.tanush.stashr.hub.ui.DashboardActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)) } catch (_: Exception) { }
            TabletLock.releaseLinkedIn()
            ScreenGuard.restore(ctx, wasOff)
        }
    }

    private suspend fun snapshot(ctx: Context): ScreenSnapshot? = withContext(Dispatchers.IO) {
        val service = WhatsAppAccessibility.instance ?: return@withContext null
        val roots = service.allRoots().filter { it.packageName?.toString() == ctx.packageName }
        if (roots.isEmpty()) return@withContext null
        val nodes = ArrayList<AccessibilityNodeInfo>()
        roots.forEach { collect(it, nodes, 0) }
        val visible = nodes.filter { it.isVisibleToUser }.take(120)
        if (visible.isEmpty()) return@withContext null
        val elements = JSONArray()
        visible.forEachIndexed { index, node ->
            val box = Rect()
            node.getBoundsInScreen(box)
            elements.put(JSONObject()
                .put("index", index)
                .put("text", node.text?.toString().orEmpty().take(180))
                .put("label", node.contentDescription?.toString().orEmpty().take(180))
                .put("hint", node.hintText?.toString().orEmpty().take(180))
                .put("contentDescription", node.contentDescription?.toString().orEmpty().take(180))
                .put("viewId", node.viewIdResourceName.orEmpty().take(100))
                .put("className", node.className?.toString().orEmpty().take(100))
                .put("editable", node.isEditable)
                .put("clickable", node.isClickable)
                .put("checkable", node.isCheckable)
                .put("checked", node.isChecked)
                .put("scrollable", node.isScrollable)
                .put("bounds", JSONObject().put("left", box.left).put("top", box.top).put("right", box.right).put("bottom", box.bottom)))
        }
        val bitmap = service.screenshot() ?: return@withContext null
        val output = ByteArrayOutputStream()
        try {
            val scaled = if (bitmap.width > 900) Bitmap.createScaledBitmap(bitmap, 900, (bitmap.height * 900f / bitmap.width).toInt(), true) else bitmap
            scaled.compress(Bitmap.CompressFormat.JPEG, 58, output)
            if (scaled !== bitmap) scaled.recycle()
        } finally { bitmap.recycle() }
        val encoded = Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
        if (encoded.length > 700000) return@withContext null
        ScreenSnapshot(visible, elements, encoded)
    }

    private fun collect(node: AccessibilityNodeInfo?, out: MutableList<AccessibilityNodeInfo>, depth: Int) {
        if (node == null || depth > 28 || out.size >= 160) return
        if (node.isVisibleToUser) out.add(node)
        for (i in 0 until node.childCount) collect(node.getChild(i), out, depth + 1)
    }

    private fun actionLabel(node: AccessibilityNodeInfo): String =
        (node.text?.toString() ?: node.contentDescription?.toString() ?: "option").take(80)

    private fun swipe(node: AccessibilityNodeInfo): Boolean {
        val service = WhatsAppAccessibility.instance ?: return false
        val r = Rect()
        node.getBoundsInScreen(r)
        if (r.isEmpty) return false
        return service.swipe(r.exactCenterX(), r.bottom - 20f, r.exactCenterX(), r.top + 20f, 350)
    }

    private suspend fun sendEvent(api: Api, runId: String, status: String, step: Int, note: String): JSONObject {
        return withContext(Dispatchers.IO) {
            api.post("/home/agent/visual-form-tests/event",
                JSONObject().put("runId", runId).put("status", status).put("step", step).put("message", note.take(230)),
                timeoutMs = 15000)
        }
    }
}
