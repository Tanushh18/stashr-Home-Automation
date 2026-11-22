package com.tanush.stashr.tv.sync

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.HandlerThread
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import com.tanush.stashr.tv.core.Health
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/**
 * Gets every new movie ready in the background before it is listed: tests that the player can jump in it,
 * repairs the jump index of an MKV that lacks a usable one, tests again, and only then lets the movie show.
 * While that runs the movie is locked (cannot be played or deleted) and reports its stage and percentage.
 */
object MovieChecker {
    /** What a movie in preparation is doing right now. */
    data class Busy(val stage: String, val pct: Int)

    const val OK = "ok"           // plays and jumps
    const val NOJUMP = "nojump"   // plays, but this file cannot be jumped in and could not be repaired
    const val BROKEN = "broken"   // the player cannot open it at all

    private val busy = ConcurrentHashMap<String, Busy>()
    private val running = AtomicBoolean(false)
    @Volatile var onChange: (() -> Unit)? = null

    private fun key(m: Movie) = m.name + "|" + m.size
    private fun prefs(ctx: Context) = ctx.applicationContext.getSharedPreferences("stashr-movie-check", Context.MODE_PRIVATE)

    /** ok / nojump / broken once checked, else null (not checked yet, or being checked). */
    fun verdict(ctx: Context, m: Movie): String? = prefs(ctx).getString(key(m), null)

    /** The stage and percent while the movie is being prepared, "Waiting" while it is queued, null when it is ready. */
    fun busy(ctx: Context, m: Movie): Busy? = busy[m.name] ?: if (verdict(ctx, m) == null) Busy("Waiting", 0) else null
    /** For the website: "ready", "preparing" or "no jumping". Needs no Context. */
    fun stateOf(m: Movie): String = busy[m.name]?.let { "preparing " + it.pct + "%" } ?: "ready"
    fun isLocked(name: String) = busy.containsKey(name)

    /** Starts the background check of every movie that has none (does nothing when it is already running). */
    fun kick(ctx: Context) {
        val app = ctx.applicationContext
        if (!running.compareAndSet(false, true)) return
        thread(name = "movie-check") {
            var worked = false
            try {
                while (true) {
                    val todo = MovieStore.list(app).filter { verdict(app, it) == null }
                    if (todo.isEmpty()) break
                    worked = true
                    for (m in todo) { try { process(app, m) } catch (e: Exception) { Health.record("movie", "Checking ${m.name} failed: " + (e.message ?: "")); finish(app, m, BROKEN) } }
                }
            } finally { running.set(false); if (worked) onChange?.invoke() }
        }
    }

    private fun set(name: String, stage: String, pct: Int) { busy[name] = Busy(stage, pct.coerceIn(0, 100)); onChange?.invoke() }
    private fun finish(ctx: Context, m: Movie, verdict: String) { prefs(ctx).edit().putString(key(m), verdict).apply(); busy.remove(m.name); onChange?.invoke() }

    private fun process(ctx: Context, m: Movie) {
        set(m.name, "Testing", 5)
        val first = probe(ctx, m)
        if (first == true) { set(m.name, "Testing", 100); finish(ctx, m, OK); return }
        // The player cannot jump in it. An MKV usually just needs its index pointer repaired.
        val isMkv = m.name.lowercase().let { it.endsWith(".mkv") || it.endsWith(".webm") }
        if (!isMkv) { finish(ctx, m, if (first == null) BROKEN else NOJUMP); return }
        set(m.name, "Looking for the jump index", 15)
        val res = MkvIndex.analyse(m.file) { set(m.name, "Looking for the jump index", 15 + it * 55 / 100) }
        when (res) {
            is MkvIndex.Result.Fixable -> {
                set(m.name, "Repairing", 75)
                MkvIndex.apply(m.file, res)
                set(m.name, "Testing again", 88)
                val again = probe(ctx, m)
                if (again == true) { set(m.name, "Testing again", 100); finish(ctx, m, OK) }
                else { Health.record("movie", "${m.name}: repaired but still cannot jump"); finish(ctx, m, if (again == null) BROKEN else NOJUMP) }
            }
            is MkvIndex.Result.AlreadyIndexed -> finish(ctx, m, NOJUMP)
            is MkvIndex.Result.Unfixable -> { Health.record("movie", "${m.name}: ${res.why}"); finish(ctx, m, NOJUMP) }
            is MkvIndex.Result.Unsupported -> { Health.record("movie", "${m.name}: ${res.why}"); finish(ctx, m, NOJUMP) }
        }
    }

    /** Opens the movie in a player with no screen and asks whether it can be jumped in. true / false, or null when it cannot be opened (or takes more than 40 s). */
    private fun probe(ctx: Context, m: Movie): Boolean? {
        val ht = HandlerThread("movie-probe").also { it.start() }
        val h = Handler(ht.looper)
        val latch = CountDownLatch(1)
        var result: Boolean? = null
        var player: ExoPlayer? = null
        h.post {
            try {
                val p = ExoPlayer.Builder(ctx).setLooper(ht.looper).build()
                player = p
                p.addListener(object : Player.Listener {
                    override fun onPlaybackStateChanged(state: Int) { if (state == Player.STATE_READY) { result = p.isCurrentMediaItemSeekable && p.duration > 0; latch.countDown() } }
                    override fun onPlayerError(error: androidx.media3.common.PlaybackException) { latch.countDown() }
                })
                p.setMediaItem(MediaItem.fromUri(Uri.fromFile(m.file)))
                p.playWhenReady = false
                p.prepare()
            } catch (e: Exception) { latch.countDown() }
        }
        latch.await(40, TimeUnit.SECONDS)
        val rel = CountDownLatch(1)
        h.post { try { player?.release() } catch (e: Exception) { } ; rel.countDown() }
        rel.await(5, TimeUnit.SECONDS)
        ht.quitSafely()
        return result
    }
}
