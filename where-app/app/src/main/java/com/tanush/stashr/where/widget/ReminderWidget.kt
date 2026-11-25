package com.tanush.stashr.where.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.RemoteViews
import com.tanush.stashr.where.R
import com.tanush.stashr.where.ui.ReminderActivity

/**
 * The home-screen widget: five buttons (Tanush, Mukta, Parveen, ShineOne Estate, the We Three group). A tap opens a small window with the
 * calendar, the time and the task, and Send. The server runs the reminder like one made in Telegram. Nothing here needs the
 * network, so the widget always draws.
 */
class ReminderWidget : AppWidgetProvider() {
    companion object {
        /** Button id, the server's contact key, and the name shown in the window. */
        val CHIPS = listOf(
            Triple(R.id.chip_tanush, "tanush", "Tanush"),
            Triple(R.id.chip_mukta, "mom", "Mukta"),
            Triple(R.id.chip_parveen, "dad", "Parveen"),
            Triple(R.id.chip_shineone, "shineone", "ShineOne Estate"),
            Triple(R.id.chip_wethree, "wethree", "We Three"))
    }

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        for (id in ids) {
            try {
                val views = RemoteViews(context.packageName, R.layout.widget_reminder)
                CHIPS.forEachIndexed { i, (viewId, key, name) ->
                    // A different address per button, so the system never mixes up the four taps.
                    val open = Intent(Intent.ACTION_VIEW, Uri.parse("stashr-reminder://who/$key"), context, ReminderActivity::class.java)
                        .putExtra(ReminderActivity.EXTRA_CONTACT, key).putExtra(ReminderActivity.EXTRA_NAME, name)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                    views.setOnClickPendingIntent(viewId, PendingIntent.getActivity(context, 900 + i, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
                }
                manager.updateAppWidget(id, views)
            } catch (e: Exception) {
                android.util.Log.w("StashrReminderWidget", "could not draw widget $id: ${e.message}")
            }
        }
    }
}
