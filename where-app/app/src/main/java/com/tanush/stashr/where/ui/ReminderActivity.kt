package com.tanush.stashr.where.ui

import android.app.Activity
import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.tanush.stashr.where.core.Api
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import kotlin.concurrent.thread

/**
 * The small window the widget opens for one person: pick the day on a calendar, pick the time, type the task, press Send.
 * The reminder goes to the Stashr server with this phone's device token and runs like one made in Telegram.
 */
class ReminderActivity : Activity() {
    companion object {
        const val EXTRA_CONTACT = "contact"
        const val EXTRA_NAME = "name"
    }

    private val main = Handler(Looper.getMainLooper())
    private val picked: Calendar = Calendar.getInstance()
    private val dayFormat = SimpleDateFormat("EEE d MMM yyyy", Locale.getDefault())
    private val timeFormat = SimpleDateFormat("HH:mm", Locale.getDefault())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val contact = intent.getStringExtra(EXTRA_CONTACT).orEmpty()
        val name = intent.getStringExtra(EXTRA_NAME).orEmpty()
        if (contact.isEmpty()) { finish(); return }

        // Starts one hour from now, on a round five minutes.
        picked.add(Calendar.HOUR_OF_DAY, 1)
        picked.set(Calendar.MINUTE, (picked.get(Calendar.MINUTE) / 5) * 5)
        picked.set(Calendar.SECOND, 0)

        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(48, 40, 48, 32) }
        setContentView(col)
        col.addView(TextView(this).apply { text = "⏰ Reminder for $name"; textSize = 18f })

        val task = EditText(this).apply { hint = "What should it say?"; minLines = 2 }
        col.addView(task, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        val dayBtn = Button(this)
        val timeBtn = Button(this)
        fun refresh() {
            dayBtn.text = "📅  " + dayFormat.format(picked.time)
            timeBtn.text = "🕒  " + timeFormat.format(picked.time)
        }
        refresh()
        dayBtn.setOnClickListener {
            DatePickerDialog(this, { _, y, m, d -> picked.set(y, m, d); refresh() },
                picked.get(Calendar.YEAR), picked.get(Calendar.MONTH), picked.get(Calendar.DAY_OF_MONTH)).apply {
                datePicker.minDate = System.currentTimeMillis() - 1000
            }.show()
        }
        timeBtn.setOnClickListener {
            TimePickerDialog(this, { _, h, mi -> picked.set(Calendar.HOUR_OF_DAY, h); picked.set(Calendar.MINUTE, mi); refresh() },
                picked.get(Calendar.HOUR_OF_DAY), picked.get(Calendar.MINUTE), true).show()
        }
        col.addView(dayBtn)
        col.addView(timeBtn)

        val status = TextView(this).apply { setPadding(0, 16, 0, 0) }
        val send = Button(this).apply { text = "Send reminder" }
        col.addView(send)
        col.addView(status)

        send.setOnClickListener {
            val body = task.text.toString().trim()
            if (body.isEmpty()) { status.text = "Type what it should say."; return@setOnClickListener }
            if (picked.timeInMillis <= System.currentTimeMillis()) { status.text = "Pick a time in the future."; return@setOnClickListener }
            // The server reads this as a date and time in India time, the same as typing it in Telegram.
            val whenText = SimpleDateFormat("dd/MM/yy HH:mm", Locale.US).format(picked.time)
            send.isEnabled = false
            status.text = "Sending…"
            thread {
                try {
                    Api(this).createReminder(contact, body, whenText)
                    main.post {
                        Toast.makeText(this, "Reminder set for $name", Toast.LENGTH_LONG).show()
                        finish()
                    }
                } catch (e: Exception) {
                    main.post { status.text = e.message ?: "Could not send it."; send.isEnabled = true }
                }
            }
        }
    }
}
