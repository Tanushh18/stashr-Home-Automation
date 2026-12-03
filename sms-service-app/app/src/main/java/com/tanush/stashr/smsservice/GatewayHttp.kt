package com.tanush.stashr.smsservice

import android.content.Context
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** One HTTP call to a service's server. Shared by the running service and by the quick check a sleeping phone makes. */
object GatewayHttp {
    class Resp(val code: Int, val body: String, val pending: Int)

    /**
     * The addresses of the service are tried in order (best first); one that is down, asleep, or not that server
     * (HTTP 404 / 408 / 5xx / no connection) passes to the next. When all fail, Stashr is asked for the current list
     * (unless [refresh] is false: the sleeping-phone check must stay short).
     * The timeouts are long for the running service (a free server can take about a minute to wake up on the first
     * request) and short for the wake check.
     */
    fun call(
        ctx: Context, svc: Svc, method: String, path: String, body: String?, deviceId: String, deviceName: String,
        connectMs: Int = 15000, readMs: Int = 70000, refresh: Boolean = true,
    ): Resp {
        var lastError: IOException? = null
        var lastResp: Resp? = null
        for (base in Registry.bases(ctx, svc)) {
            try {
                val r = request(method, base + svc.prefix + path, Config.key(ctx, svc), body, deviceId, deviceName, connectMs, readMs)
                if (Addresses.tryNext(r.code)) { lastResp = r; continue }
                Registry.worked(ctx, svc, base)
                return r
            } catch (e: IOException) { lastError = e }
        }
        if (refresh) Registry.refreshSoon(ctx)
        return lastResp ?: throw (lastError ?: IOException("No server address"))
    }

    private fun request(
        method: String, url: String, key: String, body: String?, deviceId: String, deviceName: String,
        connectMs: Int, readMs: Int,
    ): Resp {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.requestMethod = method
            c.connectTimeout = connectMs
            c.readTimeout = readMs
            c.setRequestProperty("Authorization", "Bearer $key")
            c.setRequestProperty("X-Device-Id", deviceId)
            c.setRequestProperty("X-Device-Name", deviceName)
            c.setRequestProperty("X-App-Version", Config.APP_VERSION)
            c.setRequestProperty("X-Device-Ready", "1")
            if (body != null) {
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.outputStream.use { it.write(body.toByteArray()) }
            }
            val code = c.responseCode
            val text = if (code == 200) c.inputStream.bufferedReader().use { it.readText() } else ""
            val pending = c.getHeaderField("X-Queue-Pending")?.toIntOrNull() ?: -1
            return Resp(code, text, pending)
        } finally {
            c.disconnect()
        }
    }
}
