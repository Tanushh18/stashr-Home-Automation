package com.tanush.stashr.where.core

import android.content.Context

/** What the app remembers: the server, its device token, the person's name, the last fix and the server's last answer. */
class Prefs(ctx: Context) {
    private val p = ctx.applicationContext.getSharedPreferences("stashr-where", Context.MODE_PRIVATE)

    var server: String
        get() = p.getString("server", null) ?: com.tanush.stashr.where.BuildConfig.DEFAULT_SERVER
        set(v) = p.edit().putString("server", v.trim().trimEnd('/')).apply()

    /** The backup server. Both servers share one database, so the same device token works on either. */
    var server2: String
        get() = p.getString("server2", null) ?: com.tanush.stashr.where.BuildConfig.DEFAULT_SERVER2
        set(v) = p.edit().putString("server2", v.trim().trimEnd('/')).apply()

    /** The server that answered last: tried first next time. */
    private var good: String
        get() = p.getString("serverGood", "") ?: ""
        set(v) = p.edit().putString("serverGood", v).apply()

    /** Both servers, the one that worked last first. */
    val servers: List<String>
        get() {
            // The built-in addresses always come after the saved ones: an address saved by an older version of the app (say, only the old
            // server) must never hide the current servers. The one that answered last is tried first.
            val all = (listOf(server, server2) + com.tanush.stashr.where.BuildConfig.DEFAULT_SERVERS.split(",")).map { it.trim() }.filter { it.startsWith("https://") }.distinct()
            return if (good in all) listOf(good) + all.filter { it != good } else all
        }

    fun serverWorked(url: String) { if (good != url) good = url }
    var token: String
        get() = p.getString("token", "") ?: ""
        set(v) = p.edit().putString("token", v).apply()
    var name: String
        get() = p.getString("name", "") ?: ""
        set(v) = p.edit().putString("name", v).apply()

    val linked get() = token.isNotEmpty()

    /** The always-there "Hello, connected to your home" notification (on unless the person turns it off). */
    var statusOn: Boolean get() = p.getBoolean("statusOn", true); set(v) = p.edit().putBoolean("statusOn", v).apply()
    /** "Share notifications with Jarvis" (work/NoticeWatch.kt): off until this phone's user turns it on. */
    var shareNotices: Boolean get() = p.getBoolean("shareNotices", false); set(v) = p.edit().putBoolean("shareNotices", v).apply()

    /** Always-on mode: a foreground service keeps location working in the background. On by default for every phone; the person can switch it off on this phone only. */
    var alwaysOn: Boolean get() = p.getBoolean("alwaysOn", true); set(v) = p.edit().putBoolean("alwaysOn", v).apply()
    /** What happened to the last remote lock request (sent to Stashr with the next report). */
    var lastLockAt: Long get() = p.getLong("lastLockAt", 0L); set(v) = p.edit().putLong("lastLockAt", v).apply()
    var lastLockOk: Boolean get() = p.getBoolean("lastLockOk", false); set(v) = p.edit().putBoolean("lastLockOk", v).apply()
    var lastLockReason: String get() = p.getString("lastLockReason", "") ?: ""; set(v) = p.edit().putString("lastLockReason", v).apply()

    /** Room location: the checks also carry what this phone hears (Wi-Fi networks, optionally Bluetooth), so Stashr can say which room it is in. */
    var roomOn: Boolean get() = p.getBoolean("roomOn", false); set(v) = p.edit().putBoolean("roomOn", v).apply()
    /** Place learning: the server asks for the Wi-Fi list Android already measured with each check (read from Android's cache, no new scan). Off until the server says so; it says off on a low battery. */
    var placeOn: Boolean get() = p.getBoolean("placeOn", false); set(v) = p.edit().putBoolean("placeOn", v).apply()
    var roomBle: Boolean get() = p.getBoolean("roomBle", true); set(v) = p.edit().putBoolean("roomBle", v).apply()
    /** Auto-improve: the room scans also teach the model when Stashr is very sure (on unless switched off here or on the website). */
    var roomAuto: Boolean get() = p.getBoolean("roomAuto", true); set(v) = p.edit().putBoolean("roomAuto", v).apply()
    /** When this app last asked Android for a new Wi-Fi scan for auto-improve (at most every 10 minutes). */
    var autoScanAt: Long get() = p.getLong("autoScanAt", 0L); set(v) = p.edit().putLong("autoScanAt", v).apply()

    /** This phone's Firebase push address, sent to Stashr with every report so the server can ask for a location when this phone goes quiet. */
    var fcmToken: String
        get() = p.getString("fcmToken", "") ?: ""
        set(v) = p.edit().putString("fcmToken", v).apply()

    /** The last fix the phone took (shown on the main screen). */
    var fixLat: Double get() = Double.fromBits(p.getLong("fixLat", Double.NaN.toRawBits())); set(v) = p.edit().putLong("fixLat", v.toRawBits()).apply()
    var fixLon: Double get() = Double.fromBits(p.getLong("fixLon", Double.NaN.toRawBits())); set(v) = p.edit().putLong("fixLon", v.toRawBits()).apply()
    var fixAcc: Float get() = p.getFloat("fixAcc", 0f); set(v) = p.edit().putFloat("fixAcc", v).apply()
    var fixAt: Long get() = p.getLong("fixAt", 0L); set(v) = p.edit().putLong("fixAt", v).apply()
    var fixSpeed: Float get() = p.getFloat("fixSpeed", -1f); set(v) = p.edit().putFloat("fixSpeed", v).apply()

    /** A fix from the passive provider waiting to be uploaded by the worker. */
    var pendingLat: Double get() = Double.fromBits(p.getLong("pLat", Double.NaN.toRawBits())); set(v) = p.edit().putLong("pLat", v.toRawBits()).apply()
    var pendingLon: Double get() = Double.fromBits(p.getLong("pLon", Double.NaN.toRawBits())); set(v) = p.edit().putLong("pLon", v.toRawBits()).apply()
    var pendingAcc: Float get() = p.getFloat("pAcc", 0f); set(v) = p.edit().putFloat("pAcc", v).apply()
    var pendingAt: Long get() = p.getLong("pAt", 0L); set(v) = p.edit().putLong("pAt", v).apply()
    var pendingSpeed: Float get() = p.getFloat("pSpeed", -1f); set(v) = p.edit().putFloat("pSpeed", v).apply()

    /** A fix taken while the phone had no connection: sent first, with its real time, when the connection is back (so "left the office" is not lost). */
    var offLat: Double get() = Double.fromBits(p.getLong("offLat", Double.NaN.toRawBits())); set(v) = p.edit().putLong("offLat", v.toRawBits()).apply()
    var offLon: Double get() = Double.fromBits(p.getLong("offLon", Double.NaN.toRawBits())); set(v) = p.edit().putLong("offLon", v.toRawBits()).apply()
    var offAcc: Float get() = p.getFloat("offAcc", 0f); set(v) = p.edit().putFloat("offAcc", v).apply()
    var offAt: Long get() = p.getLong("offAt", 0L); set(v) = p.edit().putLong("offAt", v).apply()
    var offSpeed: Float get() = p.getFloat("offSpeed", -1f); set(v) = p.edit().putFloat("offSpeed", v).apply()
    var offStill: Int get() = p.getInt("offStill", 0); set(v) = p.edit().putInt("offStill", v).apply()       // offline checks in a row that found the phone standing still

    /** The last fix that reached the server. */
    var upLat: Double get() = Double.fromBits(p.getLong("upLat", Double.NaN.toRawBits())); set(v) = p.edit().putLong("upLat", v.toRawBits()).apply()
    var upLon: Double get() = Double.fromBits(p.getLong("upLon", Double.NaN.toRawBits())); set(v) = p.edit().putLong("upLon", v.toRawBits()).apply()
    var upAt: Long get() = p.getLong("upAt", 0L); set(v) = p.edit().putLong("upAt", v).apply()

    /** Wi-Fi access point at the last coordinate upload ("" if not on Wi-Fi), and when the last call of any kind reached the server. */
    var upBssid: String get() = p.getString("upBssid", "") ?: ""; set(v) = p.edit().putString("upBssid", v).apply()
    var callAt: Long get() = p.getLong("callAt", 0L); set(v) = p.edit().putLong("callAt", v).apply()
    /** The last call was the small "still here" one. */
    var lastWasSame: Boolean get() = p.getBoolean("lastWasSame", false); set(v) = p.edit().putBoolean("lastWasSame", v).apply()

    var state: String get() = p.getString("state", "") ?: ""; set(v) = p.edit().putString("state", v).apply()
    var distanceKm: Float get() = p.getFloat("distanceKm", -1f); set(v) = p.edit().putFloat("distanceKm", v).apply()
    var etaMinutes: Int get() = p.getInt("etaMinutes", -1); set(v) = p.edit().putInt("etaMinutes", v).apply()
    var lastError: String get() = p.getString("lastError", "") ?: ""; set(v) = p.edit().putString("lastError", v).apply()
    /** True (and remembers now) when the last check from opening the app was more than [ms] ago. */
    fun lastActivityCheck(ms: Long): Boolean {
        val now = System.currentTimeMillis()
        if (now - p.getLong("openCheckAt", 0L) < ms) return false
        p.edit().putLong("openCheckAt", now).apply()
        return true
    }
    /** The last answer said a family TV is showing the live map. */
    var live: Boolean get() = p.getBoolean("live", false); set(v) = p.edit().putBoolean("live", v).apply()
    /** The last answer said this phone is near one of the family's places during an arrive/leave time: take a real, fresh fix every check. */
    var precise: Boolean get() = p.getBoolean("precise", false); set(v) = p.edit().putBoolean("precise", v).apply()
    /** The final location of this low-battery spell has been sent. */
    var lowSent: Boolean get() = p.getBoolean("lowSent", false); set(v) = p.edit().putBoolean("lowSent", v).apply()
    /** When the last server answer arrived (the arrival time shown on screen counts down from it). */
    var answerAt: Long get() = p.getLong("answerAt", 0L); set(v) = p.edit().putLong("answerAt", v).apply()
    /** Until when the phone counts as "moving" (the motion sensor fired, or the last upload was far from the one before): listens closely until then. */
    var movingUntil: Long get() = p.getLong("movingUntil", 0L); set(v) = p.edit().putLong("movingUntil", v).apply()
    /** Home as the server knows it: the phone asks its OS to watch this circle (geofence), so arriving and leaving are noticed with no polling. */
    var homeLat: Double get() = Double.fromBits(p.getLong("homeLat", Double.NaN.toRawBits())); set(v) = p.edit().putLong("homeLat", v.toRawBits()).apply()
    var homeLon: Double get() = Double.fromBits(p.getLong("homeLon", Double.NaN.toRawBits())); set(v) = p.edit().putLong("homeLon", v.toRawBits()).apply()
    var homeRadius: Int get() = p.getInt("homeRadius", 200); set(v) = p.edit().putInt("homeRadius", v).apply()
    /** The geofence that is registered with Android now ("lat,lon,radius"): it is only registered again when home changes. */
    var geoKey: String get() = p.getString("geoKey", "") ?: ""; set(v) = p.edit().putString("geoKey", v).apply()
    /** What the phone itself says it is doing: still, walk, drive ("" = unknown). */
    var activity: String get() = p.getString("activity", "") ?: ""; set(v) = p.edit().putString("activity", v).apply().also { p.edit().putLong("activityAt", System.currentTimeMillis()).apply() }
    var activityAt: Long get() = p.getLong("activityAt", 0L); set(v) = p.edit().putLong("activityAt", v).apply()
    /** The activity if it is recent, "" otherwise. */
    val activityNow: String get() = Logic.activityNow(activity, activityAt, System.currentTimeMillis())
    /** Fixes kept since the last upload (see core/Trail.kt). */
    var trail: String get() = p.getString("trail", "") ?: ""; set(v) = p.edit().putString("trail", v).apply()
    /** When the health report last went up (it is sent at most every 20 minutes). */
    var healthAt: Long get() = p.getLong("healthAt", 0L); set(v) = p.edit().putLong("healthAt", v).apply()
    /** Battery use of the whole phone: the reading it is measured from, and the result in % per hour. */
    var drainBasePct: Int get() = p.getInt("drainBasePct", -1); set(v) = p.edit().putInt("drainBasePct", v).apply()
    var drainBaseAt: Long get() = p.getLong("drainBaseAt", 0L); set(v) = p.edit().putLong("drainBaseAt", v).apply()
    var drainRate: Float get() = p.getFloat("drainRate", -1f); set(v) = p.edit().putFloat("drainRate", v).apply()

    /** The app's own cost counters for today (see core/Cost.kt) and when the close watch (ACTIVE) started, 0 while idle. */
    var costRaw: String get() = p.getString("costRaw", "") ?: ""; set(v) = p.edit().putString("costRaw", v).apply()
    var activeSince: Long get() = p.getLong("activeSince", 0L); set(v) = p.edit().putLong("activeSince", v).apply()

    /** Counts one more [key] (or [amount]) in today's cost. Safe from any thread. */
    fun cost(key: String, amount: Double = 1.0) = synchronized(Prefs::class.java) { costRaw = Cost.add(costRaw, Cost.day(System.currentTimeMillis()), key, amount) }

    /** The close watch starts or stops: the time it ran is added to today's cost; while it runs this is also called from every check to keep the number current. */
    fun costActive(active: Boolean, now: Long = System.currentTimeMillis()) = synchronized(Prefs::class.java) {
        val since = activeSince
        if (since > 0 && now > since) costRaw = Cost.add(costRaw, Cost.day(now), "activeSec", (now - since) / 1000.0)
        activeSince = if (active) now else 0L
    }

    /** Saves a fix the phone heard (waiting for the worker to decide whether to upload it) and keeps it in the trail. */
    fun notePending(lat: Double, lon: Double, acc: Float, at: Long, speed: Float) {
        pendingLat = lat; pendingLon = lon; pendingAcc = acc; pendingAt = at; pendingSpeed = speed
        trail = Trail.add(trail, lat, lon, acc, at)
    }

    /** The "Physical activity" permission was asked once (it is optional: without it the motion sensor and the clock decide). */
    var askedActivity: Boolean get() = p.getBoolean("askedActivity", false); set(v) = p.edit().putBoolean("askedActivity", v).apply()
    var lastDelaySec: Int get() = p.getInt("lastDelaySec", Logic.DEFAULT_DELAY_SEC); set(v) = p.edit().putInt("lastDelaySec", v).apply()

    /** Notice ids already shown, newest last (so a repeated notice is not shown twice). */
    var seenNotices: List<String>
        get() = (p.getString("seen", "") ?: "").split('\u0001').filter { it.isNotEmpty() }
        set(v) = p.edit().putString("seen", v.takeLast(40).joinToString("\u0001")).apply()

    var updateVersion: String get() = p.getString("updVersion", "") ?: ""; set(v) = p.edit().putString("updVersion", v).apply()
    var updateCheckedAt: Long get() = p.getLong("updChecked", 0L); set(v) = p.edit().putLong("updChecked", v).apply()
    /** Shown on the setup screen once, e.g. "Stashr disconnected this phone". */
    var message: String get() = p.getString("message", "") ?: ""; set(v) = p.edit().putString("message", v).apply()

    /** Forget the link (Disconnect, or the server no longer knows this phone). The server address stays. */
    fun unlink() {
        val keepServer = server
        p.edit().clear().apply()
        server = keepServer
    }
}
