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
    fun play(ctx: Context, text: String, audio: ByteArray?, onStart: (() -> Unit)? = null, done: (() -> Unit)?) {
        val app = ctx.applicationContext
        val t = SpeechText.clean(text)
        if (t.isEmpty() || TabletLock.linkedInActive || TabletLock.whatsappWants()) { main.post { onStart?.invoke(); done?.invoke() }; return }
        main.post {
            releasePlayers()
            speaking = true
            val finish = track { speaking = false; done?.invoke() }
            if (audio != null && audio.size > 100) playWav(app, audio, finish, onStart) else speakTts(app, t, finish, onStart)
        }
    }

    /**
     * Plays a sentence while the server is still making it. ExoPlayer starts after ~150 ms of audio (Android's MediaPlayer
     * buffered seconds of a stream first, so the text was on screen long before the voice). `onStart` runs the moment sound
     * begins (the screen shows the sentence then); falls back to the finished file, then to the device's voice. Main thread.
     */
    fun playStream(ctx: Context, text: String, private: Boolean, onStart: (() -> Unit)? = null, done: (() -> Unit)?) {
        val app = ctx.applicationContext
        val t = SpeechText.clean(text)
        if (t.isEmpty() || TabletLock.linkedInActive || TabletLock.whatsappWants()) { main.post { onStart?.invoke(); done?.invoke() }; return }
        main.post {
            releasePlayers()
            speaking = true
            var finished = false
            var started = false
            val begin = { if (!started) { started = true; onStart?.invoke() }; Unit }
            val finish = track { if (!finished) { finished = true; speaking = false; done?.invoke() } }
            val fallback = { thread { val wav = fetch(app, t, private); main.post { if (finished) return@post; if (wav != null && wav.size > 100) playWav(app, wav, finish, begin) else speakTts(app, t, finish, begin) } }; Unit }
            try {
                val (uri, headers) = Api(app).speakStream(t, private)
                val http = androidx.media3.datasource.DefaultHttpDataSource.Factory()
                    .setDefaultRequestProperties(headers).setConnectTimeoutMs(5_000).setReadTimeoutMs(15_000)
                val load = androidx.media3.exoplayer.DefaultLoadControl.Builder().setBufferDurationsMs(800, 8_000, 150, 300).build()
                val exo = androidx.media3.exoplayer.ExoPlayer.Builder(app).setLoadControl(load)
                    .setMediaSourceFactory(androidx.media3.exoplayer.source.DefaultMediaSourceFactory(http)).build()
                exo.setAudioAttributes(androidx.media3.common.AudioAttributes.Builder().setUsage(androidx.media3.common.C.USAGE_ASSISTANT)
                    .setContentType(androidx.media3.common.C.AUDIO_CONTENT_TYPE_SPEECH).build(), false)
                exo.addListener(object : androidx.media3.common.Player.Listener {
                    override fun onIsPlayingChanged(isPlaying: Boolean) { if (isPlaying && exoPlayer === exo) begin() }
                    override fun onPlaybackStateChanged(state: Int) {
                        if (state == androidx.media3.common.Player.STATE_ENDED) { exo.release(); if (exoPlayer === exo) exoPlayer = null; begin(); finish() }
                    }
                    override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                        exo.release(); if (exoPlayer === exo) exoPlayer = null
                        if (!finished) { if (started) finish() else fallback() }
                    }
                })
                exoPlayer = exo
                exo.setMediaItem(androidx.media3.common.MediaItem.fromUri(uri))
                exo.playWhenReady = true
                exo.prepare()
            } catch (e: Exception) { fallback() }
        }
    }

    private var exoPlayer: androidx.media3.exoplayer.ExoPlayer? = null

    private fun releasePlayers() {
        player?.let { try { it.stop() } catch (_: Exception) {}; it.release() }
        player = null
        exoPlayer?.let { try { it.stop() } catch (_: Exception) {}; it.release() }
        exoPlayer = null
    }

    fun say(ctx: Context, text: String, private: Boolean, done: (() -> Unit)?) {
        val app = ctx.applicationContext
        val t = SpeechText.clean(text)
        if (t.isEmpty() || TabletLock.linkedInActive || TabletLock.whatsappWants()) { done?.let { main.post(it) }; return }
        stop()
        speaking = true
        val wasListening = VoiceListener.status() == "on"
        if (wasListening) VoiceListener.stop()
        // Tracked on the main thread after the stop() above has run, so that stop never ends THIS sentence.
        main.post {
            val finish = track {
                speaking = false
                if (wasListening) VoiceListener.start(app)
                done?.invoke()
            }
            speaking = true
            thread {
                val wav = try { Api(app).jarvisSpeak(t, private) } catch (e: Exception) { null }
                main.post { if (current !== finish) return@post; if (wav != null && wav.size > 100) playWav(app, wav, finish) else speakTts(app, t, finish) }
            }
        }
    }

    /**
     * Stops speaking. The cut-off sentence's "done" still runs (once): without it `speaking` stayed true, so "Hey Jarvis" ignored
     * every word and the floating Jarvis stayed busy for good. Callers that moved on (a newer turn) ignore it.
     */
    fun stop() {
        main.post {
            releasePlayers()
            tts?.stop()
            val f = current; current = null
            speaking = false
            f?.invoke()
        }
    }

    /** The "done" of what is being said now, run once: when it ends, or when it is stopped. */
    private var current: (() -> Unit)? = null
    private fun track(body: () -> Unit): () -> Unit {
        var ran = false
        lateinit var f: () -> Unit
        f = { if (!ran) { ran = true; if (current === f) current = null; body() } }
        current = f
        return f
    }

    private fun playWav(app: Context, wav: ByteArray, finish: () -> Unit, onStart: (() -> Unit)? = null) {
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
            onStart?.invoke()
        } catch (e: Exception) { onStart?.invoke(); finish() }
    }

    private fun speakTts(app: Context, text: String, finish: () -> Unit, onStart: (() -> Unit)? = null) {
        val go = {
            onStart?.invoke()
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
