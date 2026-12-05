package com.tanush.stashr.hub.ui

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import com.tanush.stashr.hub.R
import com.tanush.stashr.hub.core.Prefs
import com.tanush.stashr.hub.core.TabletMode
import com.tanush.stashr.hub.core.Ui

/**
 * What "Stashr Hub" opens while tablet mode is on: one switch to bring Stashr back. Everything that waited on the server
 * (WhatsApp messages, LinkedIn jobs, reminders, commands) runs once it is back on.
 */
class TabletModeActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!Prefs(this).tabletMode) { startActivity(Intent(this, MainActivity::class.java)); finish(); return }
        val ui = Ui(this, dark = true)
        val frame = FrameLayout(this)
        frame.addView(AuroraView(this), FrameLayout.LayoutParams(-1, -1))
        val card = ui.glassCard().apply { gravity = Gravity.CENTER_HORIZONTAL; setPadding(ui.dp(40), ui.dp(36), ui.dp(40), ui.dp(36)) }
        card.addView(ImageView(this).apply { setImageResource(R.drawable.ic_brand); layoutParams = LinearLayout.LayoutParams(ui.dp(72), ui.dp(72)) })
        card.addView(ui.text("Tablet mode is on", 30f, Color.WHITE, bold = true).apply { gravity = Gravity.CENTER })
        card.addView(ui.text("Stashr is switched off on this tablet: no Jarvis, no camera, no WhatsApp or LinkedIn work, no PIN.\n" +
            "Everything Stashr wants this tablet to do is waiting on the server and runs as soon as you turn it back on.", 16f, 0xCCFFFFFF.toInt()).apply { gravity = Gravity.CENTER })
        val row = ui.row(12).apply { gravity = Gravity.CENTER }
        row.addView(ui.pill("Turn Stashr back on", "power", strong = true) {
            TabletMode.exit(this)
            startActivity(Intent(this, DashboardActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
            finish()
        })
        row.addView(ui.pill("Keep using as a tablet", "home") { TabletMode.goHome(this); finish() })
        card.addView(row)
        frame.addView(card, FrameLayout.LayoutParams(ui.dp(620).coerceAtMost(resources.displayMetrics.widthPixels - ui.dp(32)), -2, Gravity.CENTER))
        setContentView(frame)
    }

    companion object {
        /** Asks once, then turns Stashr off on this tablet and opens the tablet's own home screen. */
        fun confirmEnter(act: Activity) {
            AlertDialog.Builder(act)
                .setTitle("Use as a normal tablet?")
                .setMessage("Stashr switches off here: Jarvis, the camera, the floating bubble, the PIN and all WhatsApp/LinkedIn work stop, and the Home button goes to the tablet's own launcher.\n\nWhat Stashr sends meanwhile waits on the server and runs when you switch it back on (open Stashr Hub from the app list).")
                .setPositiveButton("Switch to tablet") { _, _ ->
                    TabletMode.enter(act)
                    TabletMode.goHome(act)
                    act.finishAffinity()
                }
                .setNegativeButton("Cancel", null)
                .show()
        }
    }
}
