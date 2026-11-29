package com.tanush.stashr.hub.voice

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.tanush.stashr.hub.core.Api
import com.tanush.stashr.hub.core.TabletLock
import java.io.File
import java.util.Locale
import kotlin.concurrent.thread

/**
 * Jarvis speaking on the tablet: in the natural voice the owner picked on the website (the server makes it: Microsoft neural,
 * Kokoro on the server, or the owner's own trained voice; MP3 or WAV), and with Android's text-to-speech only when the server
 * cannot (offline, or "the device's own voice" was picked). Private answers are made by a voice on the server itself. The "Hey Jarvis" listener is paused while Jarvis talks,
 * so it does not hear itself. Never speaks while LinkedIn or WhatsApp is driving the screen.
 */
object JarvisVoice {
    private val main = Handler(Looper.getMainLooper())
    private var player: MediaPlayer? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    @Volatile var speaking = false
        private set

    /** Says `text`; `done` runs on the main thread when it has finished (or could not speak). */
    fun say(ctx: Context, text: String, done: (() -> Unit)? = null) = say(ctx, text, false, done)

    /** The audio for `text` from the server (MP3/WAV), or null: call off the main thread. Used to fetch the next sentence early. */
    fun fetch(ctx: Context, text: String, private: Boolean): ByteArray? {
        val t = SpeechText.clean(text)
        if (t.isEmpty()) return null
        return try { Api(ctx.applicationContext).jarvisSpeak(t, private) } catch (e: Exception) { null }
    }

    /**
     * Plays audio fetched earlier (or the device's voice for `text` when there is none); `done` on the main thread.
     * Unlike say(), it does not pause the "Hey Jarvis" listener: the Jarvis screen manages the microphone itself.
     */
    fun play(ctx: Context, text: String, audio: ByteArray?, done: (() -> Unit)?) {
        val app = ctx.applicationContext
        val t = SpeechText.clean(text)
        if (t.isEmpty() || TabletLock.linkedInActive || TabletLock.whatsappWants()) { done?.let { main.post(it) }; return }
        main.post {
            player?.let { try { it.stop() } catch (_: Exception) {}; it.release() }
            player = null
            speaking = true
            val finish = { speaking = false; done?.invoke(); Unit }
            if (audio != null && audio.size > 100) playWav(app, audio, finish) else speakTts(app, t, finish)
        }
    }

    /**
     * Plays a sentence while the server is still making it (the first words after ~0.5 s). Falls back to the finished file, then to
     * the device's voice, when streaming fails. `done` on the main thread.
     */
    fun playStream(ctx: Context, text: String, private: Boolean, done: (() -> Unit)?) {
        val app = ctx.applicationContext
        val t = SpeechText.clean(text)
        if (t.isEmpty() || TabletLock.linkedInActive || TabletLock.whatsappWants()) { done?.let { main.post(it) }; return }
        main.post {
            player?.let { try { it.stop() } catch (_: Exception) {}; it.release() }
            player = null
            speaking = true
            var finished = false
            val finish = { if (!finished) { finished = true; speaking = false; done?.invoke() }; Unit }
            val fallback = { thread { val wav = fetch(app, t, private); main.post { if (wav != null && wav.size > 100) playWav(app, wav, finish) else speakTts(app, t, finish) } }; Unit }
            try {
                val (uri, headers) = Api(app).speakStream(t, private)
                player = MediaPlayer().apply {
                    setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                    setDataSource(app, uri, headers)
                    setOnPreparedListener { it.start() }
                    setOnCompletionListener { it.release(); if (player === it) player = null; finish() }
                    setOnErrorListener { mp, _, _ -> mp.release(); if (player === mp) player = null; if (!finished) fallback(); true }
                    prepareAsync()
                }
            } catch (e: Exception) { fallback() }
        }
    }

    fun say(ctx: Context, text: String, private: Boolean, done: (() -> Unit)?) {
        val app = ctx.applicationContext
        val t = SpeechText.clean(text)
        if (t.isEmpty() || TabletLock.linkedInActive || TabletLock.whatsappWants()) { done?.let { main.post(it) }; return }
        stop()
        speaking = true
        val wasListening = VoiceListener.status() == "on"
        if (wasListening) VoiceListener.stop()
        val finish = {
            speaking = false
            if (wasListening) VoiceListener.start(app)
            done?.invoke()
            Unit
        }
        thread {
            val wav = try { Api(app).jarvisSpeak(t, private) } catch (e: Exception) { null }
            main.post { if (wav != null && wav.size > 100) playWav(app, wav, finish) else speakTts(app, t, finish) }
        }
    }

    fun stop() {
        main.post {
            player?.let { try { it.stop() } catch (_: Exception) {}; it.release() }
            player = null
            tts?.stop()
        }
    }

    private fun playWav(app: Context, wav: ByteArray, finish: () -> Unit) {
        try {
            // MP3 (Microsoft voices) or WAV (Kokoro, own voice): the file name tells MediaPlayer which.
            val isWav = wav.size > 4 && String(wav, 0, 4, Charsets.US_ASCII) == "RIFF"
            val f = File(app.cacheDir, if (isWav) "jarvis-say.wav" else "jarvis-say.mp3")
            f.writeBytes(wav)
            player = MediaPlayer().apply {
                setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                setDataSource(f.absolutePath)
                setOnCompletionListener { it.release(); player = null; finish() }
                setOnErrorListener { mp, _, _ -> mp.release(); player = null; finish(); true }
                prepare()
                start()
            }
        } catch (e: Exception) { finish() }
    }

    private fun speakTts(app: Context, text: String, finish: () -> Unit) {
        val go = {
            tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(id: String?) {}
                override fun onDone(id: String?) { main.post { finish() } }
                @Deprecated("old API") override fun onError(id: String?) { main.post { finish() } }
            })
            val r = tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "jarvis") ?: TextToSpeech.ERROR
            if (r != TextToSpeech.SUCCESS) finish()
        }
        if (tts != null && ttsReady) { go(); return }
        tts = TextToSpeech(app) { status ->
            ttsReady = status == TextToSpeech.SUCCESS
            if (ttsReady) {
                // Jarvis speaks English: a British voice when the device has one, else Indian English.
                val gb = Locale("en", "GB")
                tts?.language = if ((tts?.isLanguageAvailable(gb) ?: TextToSpeech.LANG_NOT_SUPPORTED) >= TextToSpeech.LANG_AVAILABLE) gb else Locale("en", "IN")
                tts?.setSpeechRate(1.08f)
                main.post { go() }
            } else main.post { finish() }
        }
    }
}
