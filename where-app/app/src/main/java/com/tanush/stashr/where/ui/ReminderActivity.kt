package com.tanush.stashr.where.ui

import android.app.Activity
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import com.tanush.stashr.where.core.Api
import kotlin.concurrent.thread

/**
 * The widget's form: who, what, and when. The reminder is sent to the Stashr server with this phone's device token, and
 * from there it runs exactly like a reminder made in Telegram (the same people, the same WhatsApp or Telegram route).
 */
class ReminderActivity : Activity() {
    private val main = Handler(Looper.getMainLooper())
    private val keys = mutableListOf<String>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(40, 40, 40, 40) }
        setContentView(ScrollView(this).apply { addView(col) })

        col.addView(TextView(this).apply { text = "⏰ New reminder"; textSize = 20f })
        val adapter = ArrayAdapter<String>(this, android.R.layout.simple_spinner_dropdown_item, mutableListOf("Loading…"))
        val who = Spinner(this).apply { this.adapter = adapter }
        col.addView(who, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        val msgBox = EditText(this).apply { hint = "What should it say?"; minLines = 2 }
        col.addView(msgBox)

        val whenBox = EditText(this).apply { hint = "When: +10m, +1h, +3h or 30/11/26 18:00" }
        col.addView(whenBox)

        val quick = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        for (q in listOf("+10m", "+1h", "+3h")) quick.addView(Button(this).apply { text = q; setOnClickListener { whenBox.setText(q) } })
        col.addView(quick)

        val send = Button(this).apply { text = "Schedule" }
        col.addView(send)
        val status = TextView(this).apply { setPadding(0, 24, 0, 0) }
        col.addView(status)

        // The people come from the server, so the widget always offers the same list as Telegram.
        thread {
            try {
                val arr = Api(this).reminderContacts().getJSONArray("contacts")
                val names = mutableListOf<String>()
                keys.clear()
                for (i in 0 until arr.length()) {
                    val c = arr.getJSONObject(i)
                    keys.add(c.getString("key")); names.add(c.getString("name"))
                }
                main.post { adapter.clear(); adapter.addAll(names); adapter.notifyDataSetChanged() }
            } catch (e: Exception) {
                main.post { status.text = "Could not load the people: " + (e.message ?: "no connection") }
            }
        }

        send.setOnClickListener {
            val contact = keys.getOrNull(who.selectedItemPosition)
            val body = msgBox.text.toString().trim()
            val whenText = whenBox.text.toString().trim()
            if (contact == null) { status.text = "Wait for the people to load."; return@setOnClickListener }
            if (body.isEmpty()) { status.text = "Type what it should say."; return@setOnClickListener }
            if (whenText.isEmpty()) { status.text = "Type when, like +1h or 30/11/26 18:00."; return@setOnClickListener }
            send.isEnabled = false
            status.text = "Scheduling…"
            thread {
                try {
                    val res = Api(this).createReminder(contact, body, whenText)
                    main.post {
                        Toast.makeText(this, "Scheduled for " + res.optString("name", contact), Toast.LENGTH_LONG).show()
                        finish()
                    }
                } catch (e: Exception) {
                    main.post { status.text = e.message ?: "Could not schedule it."; send.isEnabled = true }
                }
            }
        }
    }
}
