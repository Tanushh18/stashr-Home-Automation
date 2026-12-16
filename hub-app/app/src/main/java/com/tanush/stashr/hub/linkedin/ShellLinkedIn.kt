package com.tanush.stashr.hub.linkedin

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.tanush.stashr.hub.core.Api
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Tests the LinkedIn runner from a computer over adb, optionally against a test server (so a test never touches the real one):
 *   adb reverse tcp:5077 tcp:5077
 *   adb shell am broadcast -n com.tanush.stashr.hub/.linkedin.ShellLinkedIn -a com.tanush.stashr.hub.SHELL_LINKEDIN \
 *     --es action search --es args '{"keywords":"data analyst","location":"Gurugram"}' --es server http://127.0.0.1:5077 --es token sh_...
 * Only the adb shell (the DUMP permission) can call it; the answer is in logcat under "StashrShellLinkedIn".
 */
class ShellLinkedIn : BroadcastReceiver() {
    override fun onReceive(ctx: Context, i: Intent) {
        com.tanush.stashr.hub.core.PinGate.serverCommand(12 * 60_000L)     // automation: the PIN never covers it
        val app = ctx.applicationContext
        val args = try { JSONObject(i.getStringExtra("args") ?: "{}") } catch (e: Exception) { JSONObject() }
        val server = i.getStringExtra("server"); val token = i.getStringExtra("token")
        val backend = if (server != null && token != null) TestBackend(server, token) else ApiBackend(Api(app))
        LinkedInRunner.keepScreen = args.optBoolean("keepOpen", false)
        // Not held with goAsync(): Android kills a receiver that runs over 60 seconds, and a form takes longer. The bound
        // accessibility service keeps this process alive while it runs.
        CoroutineScope(Dispatchers.Main).launch {
            try {
                val r = when (i.getStringExtra("action")) {
                    "apply" -> LinkedInRunner.apply(app, args, backend)
                    "nk_search" -> NaukriRunner.search(app, args, backend)
                    "nk_apply" -> NaukriRunner.apply(app, args, backend)
                    else -> LinkedInRunner.search(app, args, backend)
                }
                Log.i("StashrShellLinkedIn", "RESULT: $r")
            } catch (e: Exception) { Log.i("StashrShellLinkedIn", "FAILED: " + (e.message ?: e.toString())) }
        }
    }
}

class ApiBackend(private val api: Api) : LinkedInRunner.Backend {
    override fun post(path: String, body: JSONObject): JSONObject = api.post(path, body, timeoutMs = if (path.endsWith("/answers")) LinkedInRunner.ANSWER_WAIT_MS + 30_000 else 60_000)
}

private class TestBackend(private val base: String, private val token: String) : LinkedInRunner.Backend {
    override fun post(path: String, body: JSONObject): JSONObject {
        val c = URL(base + path).openConnection() as HttpURLConnection
        try {
            c.requestMethod = "POST"; c.doOutput = true; c.connectTimeout = 15_000; c.readTimeout = 300_000
            c.setRequestProperty("Content-Type", "application/json"); c.setRequestProperty("Authorization", "Bearer $token")
            c.outputStream.use { it.write(body.toString().toByteArray()) }
            val text = (if (c.responseCode in 200..299) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: "{}"
            if (c.responseCode !in 200..299) throw IllegalStateException("Test server: HTTP ${c.responseCode} $text")
            return JSONObject(text)
        } finally { c.disconnect() }
    }
}
