package com.tanush.stashr.hub.voice

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import java.nio.FloatBuffer

/**
 * "Hey Jarvis" heard on the tablet itself, all the time, without Android's speech recognizer (no beeps, no restarts, little
 * battery). openWakeWord's models (Apache-2.0 code; the hey_jarvis model from github.com/dscripka/openWakeWord) run with
 * ONNX Runtime: every 80 ms of 16 kHz audio -> 8 mel frames (melspectrogram.onnx, then x/10 + 2) -> one embedding of the last
 * 76 frames (embedding_model.onnx) -> a score from the last 16 embeddings (hey_jarvis_v0.1.onnx). WakeGate decides when the
 * scores are a wake (a run of high frames, a cooldown, never during or right after Jarvis's own voice).
 * Checked on the server with synthetic voices: "Hey Jarvis" 0.997+, other sentences < 0.001, "Hey Travis" 0.36.
 */
class WakeWord(ctx: Context, private val onWake: () -> Unit) {
    private val env = OrtEnvironment.getEnvironment()
    private val mel: OrtSession
    private val emb: OrtSession
    private val ww: OrtSession
    @Volatile private var running = false
    private var thread: Thread? = null
    /** When a score is a wake (voice/WakeGate.kt). Kept across restarts of the loop, so its cooldown holds. */
    val gate = WakeGate()

    init {
        fun load(name: String) = env.createSession(ctx.assets.open("wake/$name").use { it.readBytes() }, OrtSession.SessionOptions().apply { setIntraOpNumThreads(1) })
        mel = load("melspectrogram.onnx"); emb = load("embedding_model.onnx"); ww = load("hey_jarvis_v0.1.onnx")
    }

    // Rolling buffers, the same as the checked reference: raw audio (80 ms + 30 ms context), 76 mel frames, 16 embeddings.
    private val raw = FloatArray(CHUNK + CONTEXT)
    private var rawFill = 0
    private val mels = Array(MEL_FRAMES) { FloatArray(32) { 1f } }
    private val embs = Array(EMBEDS) { FloatArray(96) }

    /** One 80 ms chunk (1280 samples, int16 scale) -> the wake score 0..1. */
    fun score(chunk: FloatArray): Float {
        System.arraycopy(raw, CHUNK, raw, 0, CONTEXT)
        System.arraycopy(chunk, 0, raw, CONTEXT, CHUNK)
        rawFill = minOf(rawFill + CHUNK, raw.size)
        val m = OnnxTensor.createTensor(env, FloatBuffer.wrap(raw), longArrayOf(1, raw.size.toLong())).use { t ->
            mel.run(mapOf(mel.inputNames.first() to t)).use { r -> (r[0].value as Array<Array<Array<FloatArray>>>) }
        }
        // output [time, 1, frames, 32]
        for (f in m[0][0]) {
            for (i in 0 until MEL_FRAMES - 1) mels[i] = mels[i + 1]
            mels[MEL_FRAMES - 1] = FloatArray(32) { f[it] / 10f + 2f }
        }
        val melIn = FloatArray(MEL_FRAMES * 32)
        for (i in 0 until MEL_FRAMES) System.arraycopy(mels[i], 0, melIn, i * 32, 32)
        val e = OnnxTensor.createTensor(env, FloatBuffer.wrap(melIn), longArrayOf(1, MEL_FRAMES.toLong(), 32, 1)).use { t ->
            emb.run(mapOf(emb.inputNames.first() to t)).use { r -> (r[0].value as Array<Array<Array<FloatArray>>>)[0][0][0].copyOf() }
        }
        for (i in 0 until EMBEDS - 1) embs[i] = embs[i + 1]
        embs[EMBEDS - 1] = e
        val wIn = FloatArray(EMBEDS * 96)
        for (i in 0 until EMBEDS) System.arraycopy(embs[i], 0, wIn, i * 96, 96)
        return OnnxTensor.createTensor(env, FloatBuffer.wrap(wIn), longArrayOf(1, EMBEDS.toLong(), 96)).use { t ->
            ww.run(mapOf(ww.inputNames.first() to t)).use { r -> (r[0].value as Array<FloatArray>)[0][0] }
        }
    }

    /** The highest score in the last couple of seconds (logged, and shown in the tablet's status for tuning). */
    @Volatile var recentPeak = 0f
        private set

    /** Starts listening on its own thread. False when the microphone could not be opened. */
    @SuppressLint("MissingPermission")
    fun start(): Boolean {
        if (running) return true
        // An older loop still finishing (it was told to stop while waiting for the microphone) must not run beside this one.
        thread?.let { if (it.isAlive && it !== Thread.currentThread()) it.join(700) }
        val rec = openMic() ?: return false
        reset()
        gate.reset()
        running = true
        val gen = ++generation
        thread = Thread({ loop(rec, gen) }, "hey-jarvis").apply { isDaemon = true; priority = Thread.MAX_PRIORITY - 1; start() }
        return true
    }

    /** Fresh buffers: what was heard before (the last "Hey Jarvis" itself) must not wake it again. */
    private fun reset() {
        java.util.Arrays.fill(raw, 0f); rawFill = 0
        for (m in mels) java.util.Arrays.fill(m, 1f)
        for (e in embs) java.util.Arrays.fill(e, 0f)
    }

    private class Mic(val rec: AudioRecord, val fx: List<android.media.audiofx.AudioEffect>) {
        fun close() { try { rec.stop() } catch (_: Exception) {}; rec.release(); fx.forEach { try { it.release() } catch (_: Exception) {} } }
    }

    @SuppressLint("MissingPermission")
    private fun openMic(): Mic? {
        val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val rec = try { AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, CHUNK * 8)) } catch (e: Exception) { return null }
        if (rec.state != AudioRecord.STATE_INITIALIZED) { rec.release(); return null }
        // Only the echo canceller (the tablet's own speaker: Jarvis talking, music). The platform's noise suppressor and gain control
        // smeared the "Hey Jarvis" sound the model was trained on (it was trained on plain audio), so they are left off.
        val fx = ArrayList<android.media.audiofx.AudioEffect>()
        if (AcousticEchoCanceler.isAvailable()) try { AcousticEchoCanceler.create(rec.audioSessionId)?.apply { enabled = true }?.let { fx.add(it) } } catch (_: Exception) {}
        try { rec.startRecording() } catch (e: Exception) { Mic(rec, fx).close(); return null }
        if (rec.recordingState != AudioRecord.RECORDSTATE_RECORDING) { Mic(rec, fx).close(); return null }
        return Mic(rec, fx)
    }

    @Volatile private var generation = 0
    private fun live(gen: Int) = running && gen == generation

    private fun loop(first: Mic, gen: Int) {
        var mic: Mic? = first
        val pcm = ShortArray(CHUNK); val f = FloatArray(CHUNK)
        var noise = 300f; var gain = 1f
        var woke = false
        var zeroChunks = 0; var badReads = 0
        var peak = 0f; var peakAt = System.currentTimeMillis()
        var warm = WARM_CHUNKS                         // the model needs ~1.3 s of audio before its score means anything
        try {
            while (live(gen)) {
                val m = mic ?: openMic().also { mic = it }
                if (m == null) { Thread.sleep(500); continue }
                var got = 0
                while (got < CHUNK && live(gen)) { val n = m.rec.read(pcm, got, CHUNK - got); if (n <= 0) break; got += n }
                if (!live(gen)) break
                // The microphone failed (another app took it, audio server restart): it is opened again, never spun on.
                if (got < CHUNK) {
                    if (++badReads >= 3) { android.util.Log.w(TAG, "microphone reads failed, reopening"); m.close(); mic = null; badReads = 0; Thread.sleep(300) }
                    continue
                }
                badReads = 0
                var sum = 0.0; var nonZero = false
                for (i in 0 until CHUNK) { val v = pcm[i].toInt(); if (v != 0) nonZero = true; sum += v.toDouble() * v }
                // Pure zeros for 4 s: Android silenced this recording (another app had the microphone). Reopen it.
                if (!nonZero) { if (++zeroChunks >= 50) { android.util.Log.w(TAG, "microphone silenced, reopening"); m.close(); mic = null; zeroChunks = 0; gate.reset(); warm = WARM_CHUNKS; reset() }; continue }
                zeroChunks = 0
                val rms = Math.sqrt(sum / CHUNK).toFloat()
                noise = if (rms < noise) noise * 0.9f + rms * 0.1f else noise * 0.998f + rms * 0.002f
                // A quiet "Hey Jarvis" from across the room is lifted toward normal loudness (up to MAX_GAIN), the gain moving
                // smoothly: a gain that jumped every 80 ms changed the sound's shape and the model missed the wake word.
                val want = if (rms > noise * 2f && rms > 30f) (TARGET_RMS / rms).coerceIn(1f, MAX_GAIN) else gain
                gain += (want - gain) * (if (want < gain) 0.6f else 0.25f)
                for (i in 0 until CHUNK) f[i] = (pcm[i] * gain).coerceIn(-32768f, 32767f)
                val s = try { score(f) } catch (e: Exception) { 0f }
                if (warm > 0) { warm--; continue }
                if (s > peak) peak = s
                val now = System.currentTimeMillis()
                if (now - peakAt >= 2000) { if (peak >= 0.05f) android.util.Log.i(TAG, "peak %.3f gain %.1f noise %.0f".format(peak, gain, noise)); recentPeak = peak; peak = 0f; peakAt = now }
                // Jarvis's own voice (and its echo just after) must not wake it.
                if (JarvisVoice.speaking) { gate.hold(now + WakeGate.GUARD_MS); continue }
                gate.threshold = THRESHOLD; gate.strong = STRONG
                if (gate.feed(s, now)) { android.util.Log.i(TAG, "wake: score %.3f (%s)".format(s, gate.level.key)); woke = true; running = false; break }
            }
        } catch (e: Exception) { android.util.Log.w(TAG, "wake loop stopped: ${e.message}") }
        finally { mic?.close() }
        if (woke && gen == generation) onWake()
    }

    /** Stops listening. Never waits on the main thread: the loop lets go of the microphone within one 80 ms chunk. */
    fun stop() {
        running = false
        generation++
        val t = thread
        if (t != null && t !== Thread.currentThread() && android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) t.join(600)
    }

    /** Listening right now (the thread is alive). */
    val isRunning get() = running && thread?.isAlive == true

    companion object {
        const val RATE = 16000
        const val CHUNK = 1280
        const val CONTEXT = 480
        const val MEL_FRAMES = 76
        const val EMBEDS = 16
        private const val TAG = "StashrWake"
        /** Tuning over adb (ShellWake): replaces the sensitivity level's threshold and top score until the app restarts. */
        @Volatile var THRESHOLD: Float? = null
        @Volatile var STRONG: Float? = null
        /** Speech is lifted toward this loudness (int16 RMS), at most MAX_GAIN times. */
        const val TARGET_RMS = 2500f
        const val MAX_GAIN = 8f
        private const val WARM_CHUNKS = 16
    }
}
