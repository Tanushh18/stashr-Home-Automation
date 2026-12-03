package com.tanush.stashr.smsservice

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

// The one server this phone talks to: Stashr. Every SMS (Stashr-connected sites's OTPs, Shine One's, the We Three lead campaign) is handed to
// Stashr and reaches the phone from there; nothing else is contacted. Everything about the sending (limits, times, which phone
// does what) is managed on Stashr / the website console; the app only holds the address list and the key it needs to reach Stashr.
// `app` is the name of the service's address list; `fallback` is the address built into the app.
class Svc(val id: String, val label: String, val app: String, val fallback: String, val prefix: String, val buildKey: String)

object Config {
    const val APP_VERSION = "1.0.0"

    val SERVICES = listOf(
        Svc("stashr", "Stashr", "stashr", Addresses.stashrServers(BuildConfig.STASHR_SERVERS).firstOrNull().orEmpty(), "/api/sms-gateway", BuildConfig.STASHR_KEY),
    )

    private const val PREFS = "gateway"
    const val KEY_ENABLED = "enabled"
    /** True while the service is awake (running); false while the phone sleeps between jobs (armed, but nothing running). */
    const val KEY_ACTIVE = "active"
    const val KEY_DEVICE_ID = "device_id"
    const val KEY_LOG = "log"
    const val KEY_SMS_KEY = "sms_key"
    /** The build's placeholder key (a build without the SMS_KEY secret): the production servers refuse it. */
    const val TEST_KEY = "test123"
    private const val MAX_LOG = 100

    // Per-service status written by the service and shown (read-only) on screen.
    fun beatKey(s: Svc) = "beat_${s.id}"
    fun lastKey(s: Svc) = "last_${s.id}"
    fun sentKey(s: Svc) = "sent_${s.id}"
    fun queueKey(s: Svc) = "queue_${s.id}"
    fun statusKey(s: Svc) = "status_${s.id}"

    fun prefs(c: Context): SharedPreferences = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    // Stable per-install id so the servers can tell the phones apart.
    fun deviceId(c: Context): String {
        val p = prefs(c)
        return p.getString(KEY_DEVICE_ID, null) ?: UUID.randomUUID().toString().also {
            p.edit().putString(KEY_DEVICE_ID, it).apply()
        }
    }

    fun deviceName(): String {
        val maker = Build.MANUFACTURER.replaceFirstChar { it.uppercase() }
        return "$maker ${Build.MODEL}".take(60)
    }

    /** The shared SMS key: the one typed on this phone, else the one built into the app. */
    fun key(c: Context, svc: Svc): String = prefs(c).getString(KEY_SMS_KEY, "").orEmpty().trim().ifEmpty { svc.buildKey }
    fun keyIsPlaceholder(c: Context): Boolean = key(c, SERVICES.first()) == TEST_KEY

    fun service(id: String): Svc? = SERVICES.firstOrNull { it.id == id }

    // ---- local history of what this phone sent (message text is never stored) ----
    class LogEntry(val time: Long, val number: String, val ok: Boolean, val detail: String, val qid: String = "", val svc: String = "")

    @Synchronized
    fun appendLog(c: Context, svc: String, number: String, ok: Boolean, detail: String, qid: String = "") {
        val p = prefs(c)
        val old = try { JSONArray(p.getString(KEY_LOG, "[]")) } catch (_: Exception) { JSONArray() }
        val fresh = JSONArray()
        fresh.put(JSONObject().put("t", System.currentTimeMillis()).put("n", number).put("ok", ok).put("d", detail).put("q", qid).put("s", svc))
        for (i in 0 until minOf(old.length(), MAX_LOG - 1)) fresh.put(old.get(i))
        p.edit().putString(KEY_LOG, fresh.toString()).apply()
    }

    fun readLog(c: Context): List<LogEntry> {
        val arr = try { JSONArray(prefs(c).getString(KEY_LOG, "[]")) } catch (_: Exception) { JSONArray() }
        return (0 until arr.length()).map {
            val o = arr.getJSONObject(it)
            LogEntry(o.getLong("t"), o.getString("n"), o.getBoolean("ok"), o.optString("d"), o.optString("q"), o.optString("s"))
        }
    }

    // Delivery report / send error arrives later: update that message's line.
    @Synchronized
    fun updateLog(c: Context, qid: String, ok: Boolean, detail: String) {
        val p = prefs(c)
        val arr = try { JSONArray(p.getString(KEY_LOG, "[]")) } catch (_: Exception) { return }
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            if (o.optString("q") == qid) {
                o.put("ok", ok).put("d", detail)
                break
            }
        }
        p.edit().putString(KEY_LOG, arr.toString()).apply()
    }
}
