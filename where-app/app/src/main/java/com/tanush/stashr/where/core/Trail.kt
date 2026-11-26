package com.tanush.stashr.where.core

import org.json.JSONArray
import org.json.JSONObject

/**
 * Fixes the phone took (or heard passively) since its last upload, kept as text lines "lat,lon,acc,at". They go up together with the next
 * report, so the radio wakes once instead of for every fix and the website still draws the whole route. Pure (no Android) for testing.
 */
object Trail {
    const val MAX = 300                       // a long trip with no internet is kept whole; the server takes this many at once
    const val MIN_GAP_MS = 60_000L
    const val MIN_MOVE_M = 50.0

    /** Adds a point unless it is the same place as the last one and under a minute later. Keeps the newest [MAX]. */
    fun add(raw: String, lat: Double, lon: Double, acc: Float, at: Long): String {
        if (lat.isNaN() || lon.isNaN() || at <= 0) return raw
        val lines = raw.split('\n').filter { it.isNotBlank() }.toMutableList()
        val last = lines.lastOrNull()?.split(',')
        if (last != null && last.size == 4) {
            val lAt = last[3].toLongOrNull() ?: 0L
            val moved = Logic.distanceM(last[0].toDoubleOrNull() ?: lat, last[1].toDoubleOrNull() ?: lon, lat, lon)
            if (at <= lAt) return raw
            if (at - lAt < MIN_GAP_MS && moved < MIN_MOVE_M) return raw
        }
        lines.add("%.6f,%.6f,%.0f,%d".format(java.util.Locale.US, lat, lon, acc, at))
        return lines.takeLast(MAX).joinToString("\n")
    }

    /** The points newer than [at]: the older ones have already gone up. */
    fun dropUpTo(raw: String, at: Long): String =
        raw.split('\n').filter { l -> l.isNotBlank() && (l.split(',').getOrNull(3)?.toLongOrNull() ?: 0L) > at }.joinToString("\n")

    /** The points older than [before] as the JSON the server reads; empty when there is nothing. */
    fun toJson(raw: String, before: Long): JSONArray {
        val out = JSONArray()
        for (l in raw.split('\n')) {
            val p = l.split(',')
            if (p.size != 4) continue
            val at = p[3].toLongOrNull() ?: continue
            if (at >= before) continue
            out.put(JSONObject().put("lat", p[0].toDouble()).put("lon", p[1].toDouble()).put("acc", p[2].toDouble()).put("at", at))
        }
        return out
    }
}
