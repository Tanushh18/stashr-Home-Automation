package com.tanush.stashr.where.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.os.Build
import android.widget.RemoteViews
import com.tanush.stashr.where.R
import com.tanush.stashr.where.ui.ReminderActivity

/** The home-screen widget: one tap opens the reminder form, which sends the reminder to the Stashr server. */
class ReminderWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        for (id in ids) {
            val open = Intent(context, ReminderActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0)
            val views = RemoteViews(context.packageName, R.layout.widget_reminder)
            views.setOnClickPendingIntent(R.id.widget_root, PendingIntent.getActivity(context, id, open, flags))
            manager.updateAppWidget(id, views)
        }
    }
}
