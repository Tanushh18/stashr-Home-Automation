package com.tanush.stashr.hub.core

import android.content.Context
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * Talks to the Stashr server with the device token. Every call is blocking: call it from a background thread or a
 * coroutine on Dispatchers.IO. Errors throw ApiError with the server's own message.
 */
class ApiError(val status: Int, message: String) : IOException(message)

class Api(ctx: Context) {
    private val prefs = Prefs(ctx)
    /** The server this call is going to; Api tries the other one when it cannot be reached (see failover). */
    @Volatile var base: String = prefs.servers.firstOrNull() ?: prefs.server
        private set

    /** Tries each server in turn: the one that worked last, then the other. Only a missing connection or a 502-504 moves on. */
    private fun <T> failover(block: () -> T): T {
        var last: IOException? = null
        for (s in prefs.servers.ifEmpty { listOf(prefs.server) }) {
            base = s
            try { val r = block(); prefs.serverWorked(s); return r }
            catch (e: ApiError) { if (e.status !in 502..504) throw e; last = e }
            catch (e: IOException) { last = e }
        }
        throw last ?: IOException("No server to reach.")
    }

    private fun open(path: String, method: String, auth: Boolean = true, timeoutMs: Int = 20000): HttpURLConnection {
        val c = URL(base + path).openConnection() as HttpURLConnection
        c.requestMethod = method
        c.connectTimeout = timeoutMs
        c.readTimeout = timeoutMs
        c.setRequestProperty("Accept", "application/json")
        c.setRequestProperty("User-Agent", "StashrHub/" + com.tanush.stashr.hub.BuildConfig.VERSION_NAME)
        if (auth) c.setRequestProperty("Authorization", "Bearer " + prefs.token)
        return c
    }

    private fun read(c: HttpURLConnection): JSONObject {
        val code = c.responseCode
        val stream = if (code in 200..299) c.inputStream else c.errorStream
        val text = stream?.bufferedReader()?.use { it.readText() } ?: ""
        val json = try { if (text.isBlank()) JSONObject() else JSONObject(text) } catch (e: Exception) { JSONObject() }
        if (code !in 200..299) throw ApiError(code, json.optString("error", "The server answered HTTP $code."))
        return json
    }

    fun get(path: String, auth: Boolean = true): JSONObject = failover {
        val c = open(path, "GET", auth)
        try { read(c) } finally { c.disconnect() }
    }

    fun post(path: String, body: JSONObject, auth: Boolean = true, timeoutMs: Int = 20000): JSONObject = failover {
        val c = open(path, "POST", auth, timeoutMs)
        try {
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json")
            c.outputStream.use { it.write(body.toString().toByteArray()) }
            read(c)
        } finally { c.disconnect() }
    }

    /** A GET whose answer is a file (the resume for a job form): the bytes and the response headers asked for (lower-case names). */
    fun getBytes(path: String, headers: List<String> = emptyList(), timeoutMs: Int = 40000): Pair<ByteArray, Map<String, String>> = failover {
        val c = open(path, "GET", true, timeoutMs)
        try {
            c.setRequestProperty("Accept", "*/*")
            val code = c.responseCode
            if (code !in 200..299) { read(c); throw ApiError(code, "The server answered HTTP $code.") }
            val bytes = c.inputStream.use { it.readBytes() }
            Pair(bytes, headers.associateWith { (c.getHeaderField(it) ?: "") })
        } finally { c.disconnect() }
    }
    /** A POST whose answer is a file (Jarvis's voice): the bytes, or null when the server answers 204 (no voice trained yet). */
    fun postBytes(path: String, body: JSONObject, timeoutMs: Int = 40000): ByteArray? = failover {
        val c = open(path, "POST", true, timeoutMs)
        try {
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json")
            c.setRequestProperty("Accept", "audio/wav, application/json")
            c.outputStream.use { it.write(body.toString().toByteArray()) }
            val code = c.responseCode
            if (code == 204) null
            else if (code in 200..299) c.inputStream.use { it.readBytes() }
            else { read(c); null }
        } finally { c.disconnect() }
    }

    /**
     * One Jarvis talk turn as a stream of JSON lines (POST /home/agent/jarvis/talk): onLine gets {"t":"text","text":…} while the
     * answer is written and {"t":"done",…} at the end. Returns the "done" line. 90 s: a long answer can take a while to finish.
     */
    /** `alts`: the recogniser's other guesses for the same words; the server's rules may find the request in one of them. */
    /**
     * One talk turn that can be cancelled (Jarvis was talked over, or the screen closed): closing its connection makes the server
     * stop the model at once and run nothing more for this turn (server/router/home.js talkStream).
     */
    class TalkCall {
        @Volatile var cancelled = false
            private set
        @Volatile var finished = false
        @Volatile internal var conn: HttpURLConnection? = null
        fun cancel() {
            if (cancelled) return
            cancelled = true
            val c = conn ?: return
            // Closing a TLS socket may touch the network: never on the main thread.
            Thread { try { c.disconnect() } catch (_: Exception) { } }.start()
        }
    }

    /** The talk turn was cancelled on purpose: nothing to show, and never sent again to the other server. */
    class TalkCancelled : RuntimeException("cancelled")

    fun jarvisTalk(text: String, alts: List<String> = emptyList(), call: TalkCall? = null, onLine: (JSONObject) -> Unit): JSONObject? = try { failover {
        if (call?.cancelled == true) throw TalkCancelled()
        val c = open("/home/agent/jarvis/talk", "POST", true, 90000)
        call?.conn = c
        var started = false
        try {
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json")
            c.setRequestProperty("Accept", "application/x-ndjson")
            val body = JSONObject().put("text", text.take(500))
            if (alts.isNotEmpty()) body.put("alts", org.json.JSONArray(alts.take(3).map { it.take(300) }))
            c.outputStream.use { it.write(body.toString().toByteArray()) }
            val code = c.responseCode
            if (code !in 200..299) { read(c); null }
            else {
                var done: JSONObject? = null
                c.inputStream.bufferedReader().useLines { lines ->
                    for (line in lines) {
                        if (call?.cancelled == true) throw TalkCancelled()
                        val t = line.trim()
                        if (t.isEmpty()) continue
                        val o = try { JSONObject(t) } catch (e: Exception) { continue }
                        started = true
                        if (o.optString("t") == "done") done = o
                        onLine(o)
                    }
                }
                done
            }
        } catch (e: IOException) {
            if (call?.cancelled == true) throw TalkCancelled()
            // The answer had started: the server may already have acted on it. Asking the other server would do it twice.
            if (started && e !is ApiError) throw ApiError(499, "The connection dropped in the middle of the answer.")
            throw e
        } finally { c.disconnect() }
    } } finally { call?.finished = true }

    /** Jarvis's answer in the owner's own voice (Piper on the server); null when it is not trained yet. */
    /** The streamed voice of one sentence (GET, played by MediaPlayer as it arrives) and the header it needs. */
    fun speakStream(text: String, private: Boolean = false): Pair<android.net.Uri, Map<String, String>> {
        val server = prefs.servers.firstOrNull() ?: prefs.server
        val uri = android.net.Uri.parse(server + "/home/agent/jarvis/speak.mp3").buildUpon().appendQueryParameter("text", text.take(600)).apply { if (private) appendQueryParameter("private", "1") }.build()
        return uri to mapOf("Authorization" to "Bearer " + prefs.token)
    }

    /** The last picture of the Mac's screen ("show my laptop screen"), or null when there is none. */
    fun macScreen(): ByteArray? = failover {
        val c = open("/home/agent/jarvis/screen.jpg", "GET", true, 20000)
        try { if (c.responseCode in 200..299) c.inputStream.use { it.readBytes() } else null } finally { c.disconnect() }
    }

    fun jarvisSpeak(text: String, private: Boolean = false): ByteArray? = postBytes("/home/agent/jarvis/speak", JSONObject().put("text", text.take(600)).put("private", private))

    /** POST /home/agent/pair: the 8-letter code in, the device token out. */
    fun pair(code: String, name: String): JSONObject = post("/home/agent/pair", JSONObject().put("code", code).put("name", name), auth = false)

    /** POST /home/agent/link: the tablet's fixed code from the Stashr website and a name in; { token, device } out. */
    fun linkTablet(code: String, name: String): JSONObject = post("/home/agent/link", JSONObject().put("code", code).put("name", name).put("kind", "hub"), auth = false)

    /** POST /home/agent/report: status in, { commands: [{ id, type, args }], childCommands } out. */
    fun report(body: JSONObject): JSONObject = post("/home/agent/report", body, timeoutMs = 45000)

    /** Control-only check-in while Stashr is in tablet mode; sends no battery, location or Wi-Fi details. */
    fun tabletControl(): JSONObject = post("/home/agent/control", JSONObject(), timeoutMs = 12000)

    fun dashboard(): JSONObject = get("/home/agent/dashboard")
    /** Aggregate-only queue snapshot for the Hub home screen; no individual job or task records are exposed. */
    fun tabletQueueSummary(): JSONObject = get("/home/agent/tablet-queue/summary")
    /** Jarvis on the server may take up to ~50 s on its small CPU: `wait` tells it how long this request waits before it answers later instead. */
    fun assistant(text: String): JSONObject = post("/home/agent/assistant", JSONObject().put("text", text).put("wait", 50), timeoutMs = 60000)
    fun runScene(id: String): JSONObject = post("/home/agent/scene/" + URLEncoder.encode(id, "UTF-8"), JSONObject())
    fun today(): JSONObject = get("/home/agent/today")
    fun houseMap(): JSONObject = get("/home/agent/map")
    /** The room model: everything it knows now (GET), and Start / Stop (POST). The website shows the same numbers. */
    fun roomLive(): JSONObject = get("/home/agent/room/live")
    fun roomModel(on: Boolean): JSONObject = post("/home/agent/room/model", JSONObject().put("on", on))
    fun slideshow(): JSONObject = get("/home/agent/slideshow")

    /** The picture for one queued WhatsApp message (GET /wa/agent/image/:sendId), as bytes. */
    fun waImage(sendId: String): ByteArray = failover {
        val c = open("/wa/agent/image/" + URLEncoder.encode(sendId, "UTF-8"), "GET", timeoutMs = 60000)
        try {
            if (c.responseCode !in 200..299) throw ApiError(c.responseCode, "The picture is not available")
            c.inputStream.use { it.readBytes() }
        } finally { c.disconnect() }
    }

    /** The exact Drive document for one queued Stashr send (private, device-token authenticated). */
    fun waDocument(sendId: String): ByteArray = failover {
        val c = open("/wa/agent/document/" + URLEncoder.encode(sendId, "UTF-8"), "GET", timeoutMs = 120000)
        try {
            if (c.responseCode !in 200..299) throw ApiError(c.responseCode, "The document is not available")
            val declared = c.getHeaderFieldLong("Content-Length", -1L)
            if (declared > 20L * 1024 * 1024) throw ApiError(413, "The document is larger than 20 MB")
            val bytes = c.inputStream.use { it.readBytes() }
            if (bytes.isEmpty()) throw ApiError(415, "The document is empty")
            if (bytes.size > 20 * 1024 * 1024) throw ApiError(413, "The document is larger than 20 MB")
            bytes
        } finally { c.disconnect() }
    }

    /** A slideshow photo's bytes. */
    fun slideshowFile(id: String): ByteArray = failover {
        val c = open("/home/agent/slideshow/file?id=" + URLEncoder.encode(id, "UTF-8"), "GET", timeoutMs = 60000)
        try {
            if (c.responseCode !in 200..299) throw ApiError(c.responseCode, "Photo not available")
            c.inputStream.use { it.readBytes() }
        } finally { c.disconnect() }
    }

    /** POST /home/agent/media: a JPEG photo or an MP4 clip from the camera. reason: motion | snapshot | clip. */
    fun uploadMedia(kind: String, reason: String, bytes: ByteArray): JSONObject = failover {
        val c = open("/home/agent/media?kind=$kind&reason=$reason", "POST", timeoutMs = 120000)
        try {
            c.doOutput = true
            c.setRequestProperty("Content-Type", if (kind == "video") "video/mp4" else "image/jpeg")
            c.setFixedLengthStreamingMode(bytes.size)
            c.outputStream.use { it.write(bytes) }
            read(c)
        } finally { c.disconnect() }
    }

    /** POST /home/agent/live: one small JPEG frame of the live view. */
    fun uploadLive(bytes: ByteArray): JSONObject = failover {
        val c = open("/home/agent/live", "POST", timeoutMs = 15000)
        try {
            c.doOutput = true
            c.setRequestProperty("Content-Type", "image/jpeg")
            c.setFixedLengthStreamingMode(bytes.size)
            c.outputStream.use { it.write(bytes) }
            read(c)
        } finally { c.disconnect() }
    }

    /** GET /api/mobile-updates/hub/latest. */
    fun hubLatest(currentVersionCode: Int): JSONObject = get("/api/mobile-updates/hub/latest?currentVersionCode=$currentVersionCode", auth = true)   // the device token tells Stashr which tablet is asking

    /** Downloads a URL into a file (the update APK). */
    fun download(url: String, into: File) {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = 20000; c.readTimeout = 120000
        try {
            if (c.responseCode !in 200..299) throw ApiError(c.responseCode, "Download failed: HTTP ${c.responseCode}")
            c.inputStream.use { input -> into.outputStream().use { input.copyTo(it) } }
        } finally { c.disconnect() }
    }
}

@Suppress("unused")
private fun ByteArrayOutputStream.bytes() = toByteArray()
