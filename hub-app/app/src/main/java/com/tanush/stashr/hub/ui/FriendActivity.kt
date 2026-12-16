package com.tanush.stashr.hub.ui

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import com.tanush.stashr.hub.core.Api
import com.tanush.stashr.hub.core.HubService
import com.tanush.stashr.hub.core.Ui
import com.tanush.stashr.hub.whatsapp.WhatsAppAccessibility
import kotlin.concurrent.thread

/** The friend's whole app: how many jobs have been applied to, and the one permission the applying needs. */
class FriendActivity : Activity() {
    override fun onResume() {
        super.onResume()
        HubService.start(this)
        val ui = Ui(this)
        val (root, col) = ui.page()
        col.addView(ui.eyebrow("Stashr Hub"))
        col.addView(ui.h1("Jobs applied"))
        val card = ui.card("Applications")
        val numbers = ui.body("Loading…")
        card.addView(numbers)
        col.addView(card)
        if (WhatsAppAccessibility.instance == null) {
            col.addView(ui.dim("Applying needs the accessibility switch for Stashr Hub, and LinkedIn signed in on this tablet."))
            col.addView(ui.primary("Open accessibility settings") { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) })
        }
        setContentView(root)
        thread {
            val text = try {
                val r = Api(this).get("/home/agent/friend/counts")
                val t = r.getJSONObject("today"); val l = r.getJSONObject("lifetime")
                "Today: ${t.getInt("total")}  (LinkedIn ${t.getInt("easy")}, company sites ${t.getInt("company")})\n\nAll time: ${l.getInt("total")}  (LinkedIn ${l.getInt("easy")}, company sites ${l.getInt("company")})"
            } catch (e: Exception) { e.message ?: "Could not read the numbers." }
            runOnUiThread { numbers.text = text }
        }
    }
}
