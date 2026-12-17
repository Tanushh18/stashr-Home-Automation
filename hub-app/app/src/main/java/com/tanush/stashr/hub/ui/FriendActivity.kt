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
        // Test the LinkedIn apply flow: one opening is found and its form filled, never sent.
        val testCard = ui.card("Test LinkedIn apply")
        val testText = ui.body("Finds one opening for your first role and fills its form to the end. Nothing is sent.")
        testCard.addView(testText)
        fun showTest() = thread {
            val t = try {
                val x = Api(this).get("/home/agent/friend/test").optJSONObject("test")
                if (x == null) "No test yet." else {
                    val state = (if (x.optBoolean("running")) "Running…" else if (x.optBoolean("finished")) (if (x.optBoolean("ok")) "Done." else "Finished: no form was filled.") else "No answer from the tablet.") +
                        " Filled ${x.optInt("filled")} of ${x.optInt("asked")}, failed ${x.optInt("failed")}, ${x.optInt("seconds") / 60} min ${x.optInt("seconds") % 60} s" + (if (x.has("perApp") && !x.isNull("perApp")) ", about ${x.optInt("perApp")} s each." else ".")
                    val lines = x.optJSONArray("lines"); val rows = ArrayList<String>()
                    if (lines != null) for (i in maxOf(0, lines.length() - 8) until lines.length()) rows.add(lines.getJSONObject(i).optString("text"))
                    state + "\n" + rows.joinToString("\n")
                }
            } catch (e: Exception) { e.message ?: "Could not read the test." }
            runOnUiThread { testText.text = t }
        }
        for (n in listOf(1, 3, 5)) testCard.addView(ui.primary(if (n == 1) "Test LinkedIn apply (1 application)" else "Test with $n applications") {
            thread {
                val t = try { Api(this).post("/home/agent/friend/test", org.json.JSONObject().put("count", n)); "Started on this tablet. Come back in a few minutes." } catch (e: Exception) { e.message ?: "Could not start the test." }
                runOnUiThread { testText.text = t }
            }
        })
        testCard.addView(ui.primary("Show the result") { showTest() })
        col.addView(testCard)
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
