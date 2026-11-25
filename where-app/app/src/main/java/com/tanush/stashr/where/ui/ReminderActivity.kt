package com.tanush.stashr.where.ui

import android.app.Activity
import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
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
 * Each person has their own accent colour, the same as the dot on their widget button.
 */
class ReminderActivity : Activity() {
    companion object {
        const val EXTRA_CONTACT = "contact"
        const val EXTRA_NAME = "name"
        private val ACCENT = mapOf("tanush" to "#2AABEE", "mom" to "#E8798F", "dad" to "#F5C86A", "shineone" to "#3DBEA5", "wethree" to "#8E7CF0")
    }

    private val main = Handler(Looper.getMainLooper())
    private val picked: Calendar = Calendar.getInstance()
    private val dayFormat = SimpleDateFormat("EEE d MMM yyyy", Locale.getDefault())
    private val timeFormat = SimpleDateFormat("HH:mm", Locale.getDefault())

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun pill(color: Int, stroke: Int? = null) = GradientDrawable().apply {
        setColor(color); cornerRadius = dp(14).toFloat()
        if (stroke != null) setStroke(dp(1), stroke)
    }
    private fun gap(top: Int) = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(top) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val contact = intent.getStringExtra(EXTRA_CONTACT).orEmpty()
        val name = intent.getStringExtra(EXTRA_NAME).orEmpty()
        if (contact.isEmpty()) { finish(); return }
        val accent = Color.parseColor(ACCENT[contact] ?: "#F5C86A")

        // Starts one hour from now, on a round five minutes.
        picked.add(Calendar.HOUR_OF_DAY, 1)
        picked.set(Calendar.MINUTE, (picked.get(Calendar.MINUTE) / 5) * 5)
        picked.set(Calendar.SECOND, 0)

        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(18), dp(20), dp(16)) }
        setContentView(col)

        // Title: a dot in the person's colour, the name, and what this is.
        val head = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        head.addView(TextView(this).apply { background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(accent) } },
            LinearLayout.LayoutParams(dp(12), dp(12)).apply { marginEnd = dp(10) })
        head.addView(TextView(this).apply { text = "Reminder for $name"; textSize = 19f; setTextColor(Color.parseColor("#14232C")); setTypeface(typeface, android.graphics.Typeface.BOLD) })
        col.addView(head)

        val task = EditText(this).apply {
            hint = "What should it say?"; minLines = 2; setPadding(dp(14), dp(12), dp(14), dp(12))
            background = pill(Color.parseColor("#F3F5F7"), Color.parseColor("#D9DFE4"))
        }
        col.addView(task, gap(14))

        val dayBtn = Button(this)
        val timeBtn = Button(this)
        for (b in listOf(dayBtn, timeBtn)) { b.isAllCaps = false; b.textSize = 15f; b.setTextColor(Color.parseColor("#14232C")); b.background = pill(Color.parseColor("#E9EEF2")) }
        fun refresh() {
            dayBtn.text = "📅   " + dayFormat.format(picked.time)
            timeBtn.text = "🕒   " + timeFormat.format(picked.time)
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
        col.addView(dayBtn, gap(12))
        col.addView(timeBtn, gap(8))

        val send = Button(this).apply {
            text = "Send reminder"; isAllCaps = false; textSize = 16f; setTextColor(Color.parseColor("#0A1117"))
            setTypeface(typeface, android.graphics.Typeface.BOLD); background = pill(accent)
        }
        col.addView(send, gap(16))
        val status = TextView(this).apply { setTextColor(Color.parseColor("#B3261E")); textSize = 13f }
        col.addView(status, gap(8))

        send.setOnClickListener {
            val body = task.text.toString().trim()
            if (body.isEmpty()) { status.text = "Type what it should say."; return@setOnClickListener }
            if (picked.timeInMillis <= System.currentTimeMillis()) { status.text = "Pick a time in the future."; return@setOnClickListener }
            // The server reads this as a date and time in India time, the same as typing it in Telegram.
            val whenText = SimpleDateFormat("dd/MM/yy HH:mm", Locale.US).format(picked.time)
            send.isEnabled = false
            status.setTextColor(Color.parseColor("#5B6B75"))
            status.text = "Sending…"
            thread {
                try {
                    Api(this).createReminder(contact, body, whenText)
                    main.post {
                        Toast.makeText(this, "Reminder set for $name", Toast.LENGTH_LONG).show()
                        finish()
                    }
                } catch (e: Exception) {
                    main.post { status.setTextColor(Color.parseColor("#B3261E")); status.text = e.message ?: "Could not send it."; send.isEnabled = true }
                }
            }
        }
    }
}
