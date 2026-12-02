package com.tanush.stashr.hub.formagent

import android.content.Context
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.SamplerConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/** Local, text-only Qwen. Model weights download to private storage and never enter the APK. */
internal class OnDeviceQwen(context: Context) {
    companion object {
        const val MODEL_NAME = "Qwen3-0.6B INT4"
        private const val MODEL_URL = "https://huggingface.co/litert-community/Qwen3-0.6B/resolve/main/Qwen3-0.6B_dynamic_wi4b32_afp32.litertlm?download=true"
        private const val LOW_RAM_BYTES = 4L * 1024L * 1024L * 1024L
        private const val LOW_RAM_MAX_TOKENS = 2048
        private const val MIN_MODEL_BYTES = 250L * 1024L * 1024L
        private const val MAX_MODEL_BYTES = 600L * 1024L * 1024L
        private const val SYSTEM_PROMPT =
            "You are Stashr's on-device form assistant. Operate only the owned Stashr demo form. " +
            "Read the supplied Android Accessibility text tree and return exactly one JSON object. " +
            "Allowed types: fill, click, toggle, scroll, wait, complete. " +
            "For fill, use only valueKey fullName, email, phone, experience, location. " +
            "For click, use only Continue, Review application, Submit test application, Start over. " +
            "For toggle, use only Kotlin, Node.js, Remote, Hybrid, On-site. " +
            "Use the exact element index. Never invent personal data or an action outside this list. " +
            "Use complete only if the success text is already visible. If unsure, return wait. " +
            "JSON: {\"type\":\"fill|click|toggle|scroll|wait|complete\",\"targetIndex\":0,\"valueKey\":\"email\",\"confidence\":0.0,\"reason\":\"brief\"}."
    }

    private val app = context.applicationContext
    private val file = File(File(app.filesDir, "models"), "Qwen3-0.6B_dynamic_wi4b32_afp32.litertlm")
    private val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "stashr-qwen-local").apply { isDaemon = true } }
    private val dispatcher = executor.asCoroutineDispatcher()
    private var engine: Engine? = null
    private var backend = ""

    suspend fun prepare(onProgress: suspend (String) -> Unit): String {
        if (!file.isFile || file.length() !in MIN_MODEL_BYTES..MAX_MODEL_BYTES) {
            file.parentFile?.mkdirs()
            onProgress("Downloading $MODEL_NAME to the tablet (about 328 MiB; first use only).")
            download { percent -> onProgress("Downloading local Qwen model: $percent%") }
        }
        withContext(dispatcher) {
            if (engine == null) {
                var loaded = false
                // Low-RAM tablets (e.g. a 3 GB Galaxy Tab A7): GPU set-up of the model needs more memory than is free, and Android's
                // low-memory killer stops the whole Hub mid-load. Those load on CPU with a small context window instead.
                val lowRam = isLowRam()
                val maxTokens = if (lowRam) LOW_RAM_MAX_TOKENS else null
                if (!lowRam) try {
                    val candidate = Engine(EngineConfig(modelPath = file.absolutePath, backend = Backend.GPU(), cacheDir = app.cacheDir.absolutePath))
                    candidate.initialize()
                    engine = candidate
                    backend = "GPU"
                    loaded = true
                } catch (_: Exception) {
                    // LiteRT-LM engines are not closed when initialize() itself fails.
                }
                if (!loaded) {
                    val candidate = Engine(EngineConfig(modelPath = file.absolutePath, backend = Backend.CPU(), maxNumTokens = maxTokens, cacheDir = app.cacheDir.absolutePath))
                    candidate.initialize()
                    engine = candidate
                    backend = "CPU"
                }
            }
        }
        onProgress("$MODEL_NAME ready on $backend.")
        return backend
    }

    private fun isLowRam(): Boolean {
        val am = app.getSystemService(android.content.Context.ACTIVITY_SERVICE) as android.app.ActivityManager
        val info = android.app.ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }
        return am.isLowRamDevice || info.totalMem < LOW_RAM_BYTES
    }

    /** Fresh context per screen prevents old screen history accumulating in the model context window. */
    suspend fun generate(prompt: String): String = withContext(dispatcher) {
        val active = engine ?: error("The on-device Qwen model is not loaded.")
        val conversation = active.createConversation(ConversationConfig(
            systemInstruction = Contents.of(SYSTEM_PROMPT),
            samplerConfig = SamplerConfig(topK = 1, topP = 1.0, temperature = 0.0)
        ))
        try {
            val out = StringBuilder()
            // Qwen3 supports `enable_thinking=false` in its prompt template. This is a short UI-planning turn,
            // so disable long reasoning and cap output to keep every tablet interaction responsive.
            conversation.sendMessageAsync(
                prompt,
                extraContext = mapOf("enable_thinking" to false),
                maxOutputToken = 192
            ).collect { chunk -> out.append(chunk.toString()) }
            out.toString().trim()
        } finally {
            conversation.close()
        }
    }

    private suspend fun download(onProgress: suspend (Int) -> Unit) = withContext(Dispatchers.IO) {
        val part = File(file.parentFile, file.name + ".part")
        part.delete()
        var connection: HttpURLConnection? = null
        try {
            connection = (URL(MODEL_URL).openConnection() as HttpURLConnection).apply {
                connectTimeout = 25_000
                readTimeout = 60_000
                instanceFollowRedirects = true
                requestMethod = "GET"
                setRequestProperty("User-Agent", "StashrHub/1.0")
            }
            val status = connection.responseCode
            check(status in 200..299) { "Model download failed (HTTP $status)." }
            val expected = connection.contentLengthLong
            check(expected <= 0L || expected in MIN_MODEL_BYTES..MAX_MODEL_BYTES) { "Unexpected model file size; refusing to load it." }
            var written = 0L
            var lastPercent = -1
            connection.inputStream.use { input ->
                FileOutputStream(part).use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        output.write(buffer, 0, count)
                        written += count
                        check(written <= MAX_MODEL_BYTES) { "Model download exceeded the allowed size." }
                        if (expected > 0L) {
                            val percent = ((written * 100L) / expected).toInt().coerceIn(0, 100)
                            if (percent >= lastPercent + 10) {
                                lastPercent = percent
                                onProgress(percent)
                            }
                        }
                    }
                    output.fd.sync()
                }
            }
            check(written in MIN_MODEL_BYTES..MAX_MODEL_BYTES) { "Model download incomplete or invalid ($written bytes)." }
            if (!part.renameTo(file)) {
                part.copyTo(file, overwrite = true)
                part.delete()
            }
        } catch (e: Exception) {
            part.delete()
            throw IllegalStateException("Could not download the on-device Qwen model: ${e.message}", e)
        } finally {
            connection?.disconnect()
        }
    }

    suspend fun close() {
        withContext(dispatcher) {
            engine?.let { active ->
                try { active.close() } catch (_: Exception) { }
                engine = null
            }
        }
        dispatcher.close()
        executor.shutdown()
    }
}
