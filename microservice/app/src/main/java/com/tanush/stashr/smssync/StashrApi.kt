package com.tanush.stashr.smssync

import android.content.Context
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

class StashrApiException(
    val statusCode: Int,
    override val message: String,
    val payload: JSONObject = JSONObject()
) : Exception(message)

/** Small HTTPS-only client for the same authenticated API used by Stashr Mobile. */
object StashrApi {
    val DEFAULT_SERVERS = listOf(
        "https://api.130-210-11-74.sslip.io",
        "https://password-manager-server-g305.onrender.com",
        "https://password-manager-server-xxdr.onrender.com",
        "https://password-manager-server-10od.onrender.com",
        "https://stashr-home-automation.onrender.com",
        "https://stashr-home-automation-gk9p.onrender.com"
    )

    private data class Reply(val status: Int, val body: String)

    fun refreshServers(context: Context): Boolean {
        for (base in AppPreferences.serverList(context)) {
            try {
                val reply = execute(base, "/registry/stashr", "GET", null, null, 12_000)
                if (reply.status in 200..299) {
                    val json = JSONObject(reply.body.ifBlank { "{}" })
                    val urls = json.optJSONArray("urls") ?: continue
                    val fresh = (0 until urls.length()).mapNotNull { urls.optString(it).trim().takeIf { it.startsWith("https://") } }
                    if (fresh.isNotEmpty()) {
                        AppPreferences.saveServerList(context, fresh + DEFAULT_SERVERS)
                        return true
                    }
                }
            } catch (_: Exception) { }
        }
        return false
    }

    fun login(context: Context, email: String, password: String, code: String): JSONObject {
        val body = JSONObject()
            .put("email", email.trim())
            .put("password", password)
            .put("client", "mobile")
        if (code.isNotBlank()) body.put("code", code.trim())
        return request(context, "/login", "POST", body, authenticated = false, timeoutMs = 45_000)
    }

    fun request(
        context: Context,
        path: String,
        method: String = "GET",
        body: JSONObject? = null,
        authenticated: Boolean = true,
        timeoutMs: Int = 30_000
    ): JSONObject {
        val token = if (authenticated) TokenVault.read(context) else null
        if (authenticated && token.isNullOrBlank()) throw StashrApiException(401, "Sign in to Stashr again.")
        var lastNetworkError: IOException? = null
        for (base in AppPreferences.serverList(context)) {
            try {
                val reply = execute(base, path, method, body, token, timeoutMs)
                val payload = parseJson(reply.body)
                if (reply.status in 200..299) return payload
                val message = payload.optString("error").ifBlank { "Stashr API returned HTTP ${reply.status}." }
                if (reply.status == 502 || reply.status == 503 || reply.status == 504) {
                    lastNetworkError = IOException(message)
                    continue
                }
                throw StashrApiException(reply.status, message, payload)
            } catch (e: StashrApiException) {
                throw e
            } catch (e: IOException) {
                lastNetworkError = e
            }
        }
        throw lastNetworkError ?: IOException("Could not connect to Stashr.")
    }

    private fun execute(
        base: String,
        path: String,
        method: String,
        body: JSONObject?,
        token: String?,
        timeoutMs: Int
    ): Reply {
        val cleanBase = base.trim().trimEnd('/')
        require(cleanBase.startsWith("https://", ignoreCase = true)) { "Only HTTPS Stashr servers are allowed." }
        val url = URL(cleanBase + if (path.startsWith('/')) path else "/$path")
        val connection = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = timeoutMs
            readTimeout = timeoutMs
            useCaches = false
            setRequestProperty("Accept", "application/json")
            setRequestProperty("X-Client", "mobile")
            setRequestProperty("X-App-Version", "1.0.0")
            if (!token.isNullOrBlank()) setRequestProperty("Authorization", "Bearer $token")
            if (body != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
        }
        return try {
            if (body != null) connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: "{}"
            Reply(status, text)
        } finally {
            connection.disconnect()
        }
    }

    private fun parseJson(value: String): JSONObject = try {
        JSONObject(value.ifBlank { "{}" })
    } catch (_: Exception) {
        JSONObject().put("message", value.take(400))
    }
}
