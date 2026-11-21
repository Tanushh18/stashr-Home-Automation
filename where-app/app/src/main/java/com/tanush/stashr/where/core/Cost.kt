package com.tanush.stashr.where.core

import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * What this app costs the phone, so it can be measured instead of guessed. Android gives no per-app battery number to an ordinary app, so the app
 * counts what drains the battery (time listening closely, GPS fixes, uploads, wake-ups) and turns it into a rough mAh. The counters go up with
 * every report and the Stashr website shows them per phone, day by day: compare days, or versions, to see if a change saved battery.
 * Stored as one text "day=YYYY-MM-DD;key=value;..." that starts again every day. Pure (no Android), for testing.
 */
object Cost {
    // Rough costs of one thing, in mAh (a typical phone: the radio stays awake a few seconds after each call, a GPS fix runs the chip ~10 s).
    private const val ACTIVE_MA = 5.0        // listening closely through Wi-Fi/cell location, per hour of it
    private const val GPS_FIX = 0.07
    private const val FUSED_FIX = 0.02
    private const val UPLOAD = 0.03
    private const val SAME = 0.02
    private const val WAKEUP = 0.01

    fun day(now: Long): String = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(now))

    fun parse(raw: String, today: String): MutableMap<String, Double> {
        val m = LinkedHashMap<String, Double>()
        var d = ""
        for (part in raw.split(';')) {
            val kv = part.split('=', limit = 2)
            if (kv.size != 2) continue
            if (kv[0] == "day") d = kv[1] else kv[1].toDoubleOrNull()?.let { m[kv[0]] = it }
        }
        return if (d == today) m else LinkedHashMap()
    }

    fun encode(m: Map<String, Double>, today: String): String = "day=$today" + m.entries.joinToString("") { ";${it.key}=${"%.2f".format(Locale.US, it.value)}" }

    /** Adds [amount] to [key] for today (everything starts again at a new day). */
    fun add(raw: String, today: String, key: String, amount: Double): String {
        val m = parse(raw, today)
        m[key] = (m[key] ?: 0.0) + amount
        return encode(m, today)
    }

    fun estimateMah(m: Map<String, Double>): Double =
        (m["activeSec"] ?: 0.0) / 3600.0 * ACTIVE_MA + (m["gpsFixes"] ?: 0.0) * GPS_FIX + (m["fusedFixes"] ?: 0.0) * FUSED_FIX +
        (m["uploads"] ?: 0.0) * UPLOAD + (m["sames"] ?: 0.0) * SAME + (m["wakeups"] ?: 0.0) * WAKEUP

    /** The JSON the report carries; the server keeps one row per phone per day. */
    fun toJson(raw: String, today: String, drainPerHour: Float, version: String): JSONObject {
        val m = parse(raw, today)
        val j = JSONObject().put("day", today).put("ver", version).put("estMah", Math.round(estimateMah(m) * 100) / 100.0)
        for ((k, v) in m) j.put(k, v)
        if (drainPerHour >= 0f) j.put("drain", drainPerHour.toDouble())
        return j
    }
}
