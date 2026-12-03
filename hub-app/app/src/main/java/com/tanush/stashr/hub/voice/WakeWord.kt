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
import android.media.audiofx.NoiseSuppressor
import java.nio.FloatBuffer

/**
 * "Hey Jarvis" heard on the tablet itself, all the time, without Android's speech recognizer (no beeps, no restarts, little
 * battery). openWakeWord's models (Apache-2.0 code; the hey_jarvis model from github.com/dscripka/openWakeWord) run with
 * ONNX Runtime: every 80 ms of 16 kHz audio -> 8 mel frames (melspectrogram.onnx, then x/10 + 2) -> one embedding of the last
 * 76 frames (embedding_model.onnx) -> a score from the last 16 embeddings (hey_jarvis_v0.1.onnx). Score above THRESHOLD = wake.
 * Checked on the server with synthetic voices: "Hey Jarvis" 0.997+, other sentences < 0.001, "Hey Travis" 0.36.
 */
class WakeWord(ctx: Context, private val onWake: () -> Unit) {
    private val env = OrtEnvironment.getEnvironment()
    private val mel: OrtSession
    private val emb: OrtSession
    private val ww: OrtSession
    @Volatile private var running = false
    private var thread: Thread? = null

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

    /** Starts listening on its own thread. False when the microphone could not be opened. */
    @SuppressLint("MissingPermission")
    fun start(): Boolean {
        if (running) return true
        val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val rec = try { AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, CHUNK * 4)) } catch (e: Exception) { return false }
        if (rec.state != AudioRecord.STATE_INITIALIZED) { rec.release(); return false }
        // The tablet's own speaker (Jarvis talking, music) is taken out of what the microphone hears, where the tablet can.
        val aec = if (AcousticEchoCanceler.isAvailable()) try { AcousticEchoCanceler.create(rec.audioSessionId)?.apply { enabled = true } } catch (e: Exception) { null } else null
        val agc = if (android.media.audiofx.AutomaticGainControl.isAvailable()) try { android.media.audiofx.AutomaticGainControl.create(rec.audioSessionId)?.apply { enabled = true } } catch (e: Exception) { null } else null
        val ns = if (NoiseSuppressor.isAvailable()) try { NoiseSuppressor.create(rec.audioSessionId)?.apply { enabled = true } } catch (e: Exception) { null } else null
        running = true
        thread = Thread({
            val pcm = ShortArray(CHUNK); val f = FloatArray(CHUNK)
            var cooldown = 0; var hits = 0; var noise = 200f
            var woke = false
            try {
                rec.startRecording()
                while (running) {
                    var got = 0
                    while (got < CHUNK && running) { val n = rec.read(pcm, got, CHUNK - got); if (n <= 0) break; got += n }
                    if (!running || got < CHUNK) continue
                    // Quiet speech: the detector was trained on normal loudness, so a soft "Hey Jarvis" from across the room is lifted
                    // to it (up to 8x). The room's own hum is tracked and never lifted: only chunks clearly above it are boosted.
                    var sum = 0.0
                    for (i in 0 until CHUNK) sum += pcm[i].toDouble() * pcm[i]
                    val rms = Math.sqrt(sum / CHUNK).toFloat()
                    noise = if (rms < noise) noise * 0.9f + rms * 0.1f else noise * 0.999f + rms * 0.001f
                    val gain = if (rms > noise * 2.2f && rms > 40f && rms < TARGET_RMS) minOf(MAX_GAIN, TARGET_RMS / rms) else 1f
                    for (i in 0 until CHUNK) f[i] = (pcm[i] * gain).coerceIn(-32768f, 32767f)
                    val s = try { score(f) } catch (e: Exception) { 0f }
                    if (cooldown > 0) { cooldown--; continue }
                    // Jarvis's own voice must not wake it: scores are ignored while it is speaking.
                    if (JarvisVoice.speaking) { hits = 0; continue }
                    // Two frames in a row above the threshold (160 ms): a real "Hey Jarvis" scores high for several frames, a
                    // cough, a TV voice or "hey Travis" for one at most.
                    hits = if (s >= THRESHOLD) hits + 1 else 0
                    // Woken: the microphone is let go of FIRST (below), then Jarvis is told, so its recognizer can start at once
                    // instead of fighting this one for the mic (that cost the first words of the question).
                    if (hits >= HITS) { hits = 0; woke = true; running = false; break }
                }
            } catch (e: Exception) { /* microphone lost: the caller restarts */ }
            finally {
                try { rec.stop() } catch (_: Exception) {}
                rec.release(); aec?.release(); ns?.release(); agc?.release()
            }
            if (woke) onWake()
        }, "hey-jarvis").apply { isDaemon = true; start() }
        return true
    }

    fun stop() {
        running = false
        if (thread !== Thread.currentThread()) thread?.join(600)
        thread = null
    }

    val isRunning get() = running

    companion object {
        const val RATE = 16000
        const val CHUNK = 1280
        const val CONTEXT = 480
        const val MEL_FRAMES = 76
        const val EMBEDS = 16
        var THRESHOLD = 0.42f
        /** Speech is lifted toward this loudness (int16 RMS), at most MAX_GAIN times. */
        const val TARGET_RMS = 2500f
        const val MAX_GAIN = 8f
        const val HITS = 2
    }
}
