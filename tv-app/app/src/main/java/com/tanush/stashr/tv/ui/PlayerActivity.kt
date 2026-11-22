package com.tanush.stashr.tv.ui

import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.WindowManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.media3.common.C
import androidx.media3.common.TrackSelectionOverride
import androidx.appcompat.app.AppCompatActivity
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import com.tanush.stashr.tv.core.Logic
import com.tanush.stashr.tv.core.Prefs
import com.tanush.stashr.tv.service.NowPlaying
import com.tanush.stashr.tv.sync.MovieStore

/** Plays a movie from the storage with Media3. Remembers where you stopped. OK shows the controls; Back leaves. */
@androidx.annotation.OptIn(markerClass = [androidx.media3.common.util.UnstableApi::class])
class PlayerActivity : AppCompatActivity() {
    private var player: ExoPlayer? = null
    private val main = Handler(Looper.getMainLooper())
    private var name = ""
    private lateinit var prefs: Prefs
    private lateinit var view: PlayerView
    private lateinit var overlay: FrameLayout
    private lateinit var seek: SeekBar
    private lateinit var posText: TextView
    private lateinit var durText: TextView
    private lateinit var playBtn: Button
    private lateinit var speedBtn: Button
    private lateinit var titleText: TextView
    private var dragging = false
    private var speedIdx = 2
    private var fitIdx = 0
    private val speeds = floatArrayOf(0.5f, 0.75f, 1f, 1.25f, 1.5f, 2f)
    private val hideRunner = Runnable { if (player?.isPlaying == true) hideControls() }
    private val tick = object : Runnable { override fun run() { updateProgress(); main.postDelayed(this, 500) } }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        prefs = Prefs(this)
        // Either a movie the app keeps (by name), or any file picked in the pendrive browser (by path).
        val picked = intent.getStringExtra(EXTRA_PATH)?.let { java.io.File(it) }?.takeIf { it.isFile }
        val movie = if (picked != null) com.tanush.stashr.tv.sync.Movie(picked.name, picked.length(), picked, false) else MovieStore.find(this, intent.getStringExtra(EXTRA_NAME).orEmpty())
        if (movie == null) { Toast.makeText(this, "That movie is not on this TV", Toast.LENGTH_LONG).show(); finish(); return }
        name = movie.name
        if (com.tanush.stashr.tv.sync.MovieChecker.isLocked(name)) { Toast.makeText(this, "This movie is still being prepared", Toast.LENGTH_LONG).show(); finish(); return }
        view = PlayerView(this).apply { setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING); useController = false; isFocusable = false }
        val root = FrameLayout(this)
        root.addView(view, ViewGroup.LayoutParams(-1, -1))
        overlay = buildControls(Logic.title(name))
        root.addView(overlay, ViewGroup.LayoutParams(-1, -1))
        setContentView(root)
        val p = ExoPlayer.Builder(this).setSeekBackIncrementMs(SKIP_MS).setSeekForwardIncrementMs(SKIP_MS).build().also { player = it }
        view.player = p
        p.setMediaItem(MediaItem.fromUri(Uri.fromFile(movie.file)))
        val at = prefs.position(name)
        if (at > 5_000) p.seekTo(at - 3_000)
        p.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                NowPlaying.playing = isPlaying; playBtn.text = if (isPlaying) "❚❚  Pause" else "▶  Play"
                if (isPlaying) scheduleHide() else main.removeCallbacks(hideRunner)
            }
            override fun onPlaybackStateChanged(state: Int) { if (state == Player.STATE_ENDED) { prefs.savePosition(name, 0); finish() } }
            override fun onPlayerError(error: androidx.media3.common.PlaybackException) { Toast.makeText(this@PlayerActivity, "Cannot play this file: " + (error.message ?: ""), Toast.LENGTH_LONG).show() }
        })
        p.prepare(); p.playWhenReady = true
        NowPlaying.title = Logic.title(name); NowPlaying.playing = true
        saveLoop(); main.post(tick); showControls()
    }

    private fun saveLoop() { main.postDelayed({ player?.let { if (it.isPlaying) prefs.savePosition(name, it.currentPosition) }; saveLoop() }, 5_000) }

    // ---------- controls ----------
    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun mmss(ms: Long): String {
        if (ms < 0) return "--:--"
        val t = ms / 1000; val h = t / 3600; val m = (t % 3600) / 60; val sec = t % 60
        return if (h > 0) "%d:%02d:%02d".format(h, m, sec) else "%02d:%02d".format(m, sec)
    }

    private fun ctl(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label; setTextColor(Color.WHITE); textSize = 14f; isAllCaps = false; isFocusable = true
        setPadding(dp(10), dp(6), dp(10), dp(6)); minWidth = 0; minimumWidth = 0
        fun bg(c: Int) = GradientDrawable().apply { cornerRadius = dp(22).toFloat(); setColor(c) }
        background = bg(0x33FFFFFF)
        setOnFocusChangeListener { v, f -> v.background = bg(if (f) 0xFF3D7BFF.toInt() else 0x33FFFFFF); v.scaleX = if (f) 1.08f else 1f; v.scaleY = v.scaleX }
        setOnClickListener { onClick(); scheduleHide() }
        layoutParams = LinearLayout.LayoutParams(-2, -2).apply { setMargins(dp(3), dp(4), dp(3), dp(4)) }
    }

    private fun buildControls(title: String): FrameLayout {
        val box = FrameLayout(this)
        box.setBackgroundColor(0x00000000)
        titleText = TextView(this).apply { text = title; setTextColor(Color.WHITE); textSize = 22f; typeface = Typeface.DEFAULT_BOLD; setPadding(dp(40), dp(24), dp(40), dp(60))
            background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, intArrayOf(0xCC000000.toInt(), 0)) }
        box.addView(titleText, FrameLayout.LayoutParams(-1, -2, Gravity.TOP))
        val bottom = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setPadding(dp(40), dp(60), dp(40), dp(20))
            background = GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP, intArrayOf(0xEE000000.toInt(), 0))
        }
        val bar = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        posText = TextView(this).apply { setTextColor(Color.WHITE); textSize = 15f; text = "00:00" }
        durText = TextView(this).apply { setTextColor(Color.WHITE); textSize = 15f; text = "--:--" }
        seek = SeekBar(this).apply {
            max = 1; keyProgressIncrement = SKIP_MS.toInt(); isFocusable = true
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(sb: SeekBar, progress: Int, fromUser: Boolean) { if (fromUser) { seekTo(progress.toLong()); posText.text = mmss(progress.toLong()); scheduleHide() } }
                override fun onStartTrackingTouch(sb: SeekBar) { dragging = true }
                override fun onStopTrackingTouch(sb: SeekBar) { dragging = false }
            })
        }
        bar.addView(posText, LinearLayout.LayoutParams(dp(80), -2))
        bar.addView(seek, LinearLayout.LayoutParams(0, -2, 1f))
        bar.addView(durText, LinearLayout.LayoutParams(dp(80), -2).apply { }); durText.gravity = Gravity.END
        val row = LinearLayout(this).apply { gravity = Gravity.CENTER; orientation = LinearLayout.HORIZONTAL }
        playBtn = ctl("❚❚  Pause") { player?.let { it.playWhenReady = !it.playWhenReady } }
        speedBtn = ctl("Speed 1x") { pickSpeed() }
        row.addView(ctl("⏮  15s") { skip(-SKIP_MS) })
        row.addView(playBtn)
        row.addView(ctl("15s  ⏭") { skip(SKIP_MS) })
        row.addView(ctl("-2m") { skip(-120_000) })
        row.addView(ctl("+2m") { skip(120_000) })
        row.addView(ctl("Audio") { pickTrack(C.TRACK_TYPE_AUDIO) })
        row.addView(ctl("Subtitles") { pickTrack(C.TRACK_TYPE_TEXT) })
        row.addView(speedBtn)
        run { lateinit var fit: Button; fit = ctl("Fit") { cycleFit(fit) }; row.addView(fit) }
        bottom.addView(bar); bottom.addView(row)
        box.addView(bottom, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))
        return box
    }

    private fun isSeekable() = player?.let { it.isCurrentMediaItemSeekable && it.duration > 0 } == true

    private fun seekTo(ms: Long) {
        val p = player ?: return
        if (!isSeekable()) { Toast.makeText(this, "This file does not support jumping", Toast.LENGTH_SHORT).show(); return }
        p.seekTo(ms.coerceIn(0, maxOf(0, p.duration - 1000)))
    }

    private fun skip(delta: Long) { player?.let { seekTo(it.currentPosition + delta); updateProgress() } }

    private fun updateProgress() {
        val p = player ?: return
        val d = p.duration
        if (d > 0 && d < Int.MAX_VALUE) { seek.max = d.toInt(); durText.text = mmss(d) } else durText.text = "--:--"
        if (!dragging) { seek.progress = p.currentPosition.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(); seek.secondaryProgress = p.bufferedPosition.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(); posText.text = mmss(p.currentPosition) }
    }

    private fun showControls(focus: Boolean = false) {
        overlay.visibility = View.VISIBLE
        if (focus && !overlay.hasFocus()) playBtn.requestFocus()
        updateProgress(); scheduleHide()
    }
    private fun hideControls() { overlay.visibility = View.GONE }
    private fun scheduleHide() { main.removeCallbacks(hideRunner); if (player?.isPlaying == true) main.postDelayed(hideRunner, 6_000) }

    private fun pickSpeed() {
        val names = speeds.map { (if (it == it.toInt().toFloat()) it.toInt().toString() else it.toString()) + "x" }.toTypedArray()
        AlertDialog.Builder(this).setTitle("Playback speed").setSingleChoiceItems(names, speedIdx) { d, i ->
            speedIdx = i; player?.setPlaybackSpeed(speeds[i]); speedBtn.text = "Speed " + names[i]; d.dismiss()
        }.show()
    }

    private fun cycleFit(b: Button) {
        val modes = intArrayOf(androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_FIT, androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_FILL, androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_ZOOM)
        val names = arrayOf("Fit", "Stretch", "Zoom")
        fitIdx = (fitIdx + 1) % modes.size; view.resizeMode = modes[fitIdx]; b.text = "" + names[fitIdx]
    }

    private fun pickTrack(type: Int) {
        val p = player ?: return
        val groups = p.currentTracks.groups.filter { it.type == type && it.isSupported }
        val label = if (type == C.TRACK_TYPE_AUDIO) "audio track" else "subtitles"
        if (groups.isEmpty()) { Toast.makeText(this, "No $label in this movie", Toast.LENGTH_SHORT).show(); return }
        val items = ArrayList<String>(); val overrides = ArrayList<TrackSelectionOverride?>()
        if (type == C.TRACK_TYPE_TEXT) { items.add("Off"); overrides.add(null) }
        var checked = if (type == C.TRACK_TYPE_TEXT) 0 else -1
        groups.forEachIndexed { gi, g ->
            val f = g.getTrackFormat(0)
            val lang = f.language?.let { java.util.Locale(it).displayLanguage }?.takeIf { it.isNotBlank() }
            items.add((lang ?: f.label ?: "Track ${gi + 1}") + (f.label?.takeIf { lang != null && it != lang }?.let { " ($it)" } ?: "") + (if (type == C.TRACK_TYPE_AUDIO && f.channelCount > 0) " · ${f.channelCount}ch" else ""))
            overrides.add(TrackSelectionOverride(g.mediaTrackGroup, 0))
            if (g.isSelected) checked = items.size - 1
        }
        AlertDialog.Builder(this).setTitle(if (type == C.TRACK_TYPE_AUDIO) "Audio" else "Subtitles").setSingleChoiceItems(items.toTypedArray(), checked) { d, i ->
            val b = p.trackSelectionParameters.buildUpon().clearOverridesOfType(type)
            val o = overrides[i]
            if (o == null) b.setTrackTypeDisabled(type, true) else b.setTrackTypeDisabled(type, false).addOverride(o)
            p.trackSelectionParameters = b.build(); d.dismiss()
        }.show()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val p = player ?: return super.dispatchKeyEvent(event)
        val down = event.action == KeyEvent.ACTION_DOWN
        val k = event.keyCode
        // Media keys work everywhere
        when (k) {
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_HEADSETHOOK -> { if (down && event.repeatCount == 0) { p.playWhenReady = !p.playWhenReady; showControls() }; return true }
            KeyEvent.KEYCODE_MEDIA_PLAY -> { if (down) { p.playWhenReady = true; showControls() }; return true }
            KeyEvent.KEYCODE_MEDIA_PAUSE -> { if (down) { p.playWhenReady = false; showControls() }; return true }
            KeyEvent.KEYCODE_MEDIA_STOP -> { if (down) finish(); return true }
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, KeyEvent.KEYCODE_MEDIA_STEP_FORWARD, KeyEvent.KEYCODE_MEDIA_NEXT -> { if (down) { skip(if (event.repeatCount > 4) 60_000 else SKIP_MS); showControls() }; return true }
            KeyEvent.KEYCODE_MEDIA_REWIND, KeyEvent.KEYCODE_MEDIA_STEP_BACKWARD, KeyEvent.KEYCODE_MEDIA_PREVIOUS -> { if (down) { skip(-(if (event.repeatCount > 4) 60_000 else SKIP_MS)); showControls() }; return true }
        }
        if (overlay.visibility != View.VISIBLE) {
            // Controls hidden: arrows seek, OK pauses, Up/Down show the controls.
            when (k) {
                KeyEvent.KEYCODE_DPAD_LEFT -> { if (down) { skip(-(if (event.repeatCount > 4) 60_000 else SKIP_MS)); showControls() }; return true }
                KeyEvent.KEYCODE_DPAD_RIGHT -> { if (down) { skip(if (event.repeatCount > 4) 60_000 else SKIP_MS); showControls() }; return true }
                KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> { if (down && event.repeatCount == 0) { p.playWhenReady = !p.playWhenReady; showControls(true) }; return true }
                KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_INFO -> { if (down) showControls(true); return true }
            }
        } else {
            if (k == KeyEvent.KEYCODE_BACK) { if (down) hideControls(); return true }
            if (down) scheduleHide()
        }
        return super.dispatchKeyEvent(event)
    }

    override fun onStop() {
        player?.let { if (name.isNotEmpty() && it.duration > 0 && it.currentPosition < it.duration - 10_000) prefs.savePosition(name, it.currentPosition) }
        player?.pause()
        super.onStop()
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        NowPlaying.title = ""; NowPlaying.playing = false
        player?.release(); player = null
        super.onDestroy()
    }

    companion object { const val EXTRA_NAME = "movie"; const val EXTRA_PATH = "path"; const val SKIP_MS = 15_000L }

}
