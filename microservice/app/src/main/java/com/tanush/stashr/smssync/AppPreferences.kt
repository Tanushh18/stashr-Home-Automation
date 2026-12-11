package com.tanush.stashr.smssync

import android.content.Context
import org.json.JSONArray

object AppPreferences {
    private const val FILE = "stashr_sms_sync"
    const val ENABLED = "enabled"
    const val EMAIL = "email"
    const val CURSOR = "sms_cursor_ms"
    const val RESCAN_TOKEN = "rescan_token"
    const val LAST_RUN = "last_run_ms"
    const val LAST_STATUS = "last_status"
    const val LAST_ADDED = "last_added"
    const val LAST_FLAGGED = "last_flagged"
    const val LAST_DUPLICATES = "last_duplicates"

    fun store(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    fun setEnabled(context: Context, enabled: Boolean) {
        store(context).edit().putBoolean(ENABLED, enabled).apply()
    }

    fun serverList(context: Context): List<String> {
        val prefs = store(context)
        val cached = try {
            val json = JSONArray(prefs.getString("servers", "[]") ?: "[]")
            (0 until json.length()).mapNotNull { json.optString(it).takeIf(::isHttps) }
        } catch (_: Exception) { emptyList() }
        return (cached + StashrApi.DEFAULT_SERVERS).distinct()
    }

    fun saveServerList(context: Context, servers: List<String>) {
        val clean = servers.map { it.trim().trimEnd('/') }.filter(::isHttps).distinct()
        store(context).edit().putString("servers", JSONArray(clean).toString()).apply()
    }

    private fun isHttps(value: String): Boolean = value.startsWith("https://", ignoreCase = true)
}
