package com.tanush.stashr.hub.ui

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.Shader
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.widget.TextView
import kotlin.math.cos
import kotlin.math.sin

/**
 * Jarvis's robotic heads-up look on the tablet: a dark grid backdrop with a slow scan line and corner brackets, and a
 * reactor-style core made of rotating tick rings, segmented arcs and a ring of voice bars. Cyan when idle or speaking,
 * bright teal while listening, amber while thinking.
 */
object Hud {
    val CYAN = Color.parseColor("#29D8FF")
    val TEAL = Color.parseColor("#5CFFE1")
    val AMBER = Color.parseColor("#FFB547")
    val BG = Color.parseColor("#02060D")
    val TEXT = Color.parseColor("#D8F6FF")
    val DIM = Color.parseColor("#6FA8BF")
    val MONO: Typeface = Typeface.MONOSPACE

    fun a(color: Int, alpha: Float) = Color.argb((alpha * 255).toInt().coerceIn(0, 255), Color.red(color), Color.green(color), Color.blue(color))

    /** A squared panel with a thin cyan edge, like a HUD window. */
    fun panel(ctx: Context, accent: Int = CYAN, strong: Boolean = false) = GradientDrawable().apply {
        setColor(if (strong) a(accent, 0.16f) else Color.parseColor("#B30A1824"))
        setStroke((ctx.resources.displayMetrics.density * 1).toInt().coerceAtLeast(1), a(accent, if (strong) 0.85f else 0.45f))
        cornerRadius = ctx.resources.displayMetrics.density * 4
    }

    fun label(ctx: Context, s: String, size: Float, color: Int = TEXT, spacing: Float = 0.12f) = TextView(ctx).apply {
        text = s; textSize = size; setTextColor(color); typeface = MONO; letterSpacing = spacing; includeFontPadding = false
    }

    /** An outlined, uppercase HUD button. */
    fun button(ctx: Context, s: String, accent: Int = CYAN, onClick: () -> Unit) = label(ctx, s.uppercase(), 13f, accent, 0.18f).apply {
        val d = ctx.resources.displayMetrics.density
        background = panel(ctx, accent)
        setPadding((16 * d).toInt(), (10 * d).toInt(), (16 * d).toInt(), (10 * d).toInt())
        gravity = Gravity.CENTER
        isClickable = true; isFocusable = false
        setOnClickListener { onClick() }
    }
}

/** Redraws a view about 30 times a second while it is on screen (smooth enough for the HUD, half the work of 60 fps). */
private class Ticker(private val v: View) : Runnable {
    var running = false
    var t = 0f
    private var last = 0L
    fun start() { if (!running) { running = true; last = android.os.SystemClock.uptimeMillis(); v.postOnAnimation(this) } }
    fun stop() { running = false; v.removeCallbacks(this) }
    override fun run() {
        if (!running) return
        val now = android.os.SystemClock.uptimeMillis()
        t += (now - last) / 1000f; last = now
        v.invalidate()
        v.postDelayed(this, 33)
    }
}

/** The backdrop: faint grid, a vignette and corner brackets drawn ONCE into a bitmap; only the slow scan line moves. */
class HudBackdrop(ctx: Context) : View(ctx) {
    private val d = ctx.resources.displayMetrics.density
    private var cache: android.graphics.Bitmap? = null
    private val scan = Paint()
    private var scanH = 0f
    private val tick = Ticker(this)
    override fun onAttachedToWindow() { super.onAttachedToWindow(); tick.start() }
    override fun onDetachedFromWindow() { tick.stop(); cache?.recycle(); cache = null; super.onDetachedFromWindow() }

    override fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) {
        cache?.recycle()
        if (w <= 0 || h <= 0) { cache = null; return }
        val b = android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.RGB_565)
        val c = Canvas(b)
        c.drawColor(Hud.BG)
        val grid = Paint().apply { color = Hud.a(Hud.CYAN, 0.05f); strokeWidth = 1f }
        val step = 36 * d
        var x = 0f; while (x < w) { c.drawLine(x, 0f, x, h.toFloat(), grid); x += step }
        var y = 0f; while (y < h) { c.drawLine(0f, y, w.toFloat(), y, grid); y += step }
        c.drawRect(0f, 0f, w.toFloat(), h.toFloat(), Paint().apply { shader = RadialGradient(w / 2f, h * 0.38f, maxOf(w, h) * 0.75f, intArrayOf(Hud.a(Hud.CYAN, 0.10f), Color.TRANSPARENT, Color.argb(200, 0, 0, 0)), floatArrayOf(0f, 0.55f, 1f), Shader.TileMode.CLAMP) })
        val m = 14 * d; val l = 36 * d; val wf = w.toFloat(); val hf = h.toFloat()
        val p = Path().apply {
            moveTo(m, m + l); lineTo(m, m); lineTo(m + l, m)
            moveTo(wf - m - l, m); lineTo(wf - m, m); lineTo(wf - m, m + l)
            moveTo(m, hf - m - l); lineTo(m, hf - m); lineTo(m + l, hf - m)
            moveTo(wf - m - l, hf - m); lineTo(wf - m, hf - m); lineTo(wf - m, hf - m - l)
        }
        c.drawPath(p, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Hud.a(Hud.CYAN, 0.55f); strokeWidth = 2 * d; style = Paint.Style.STROKE })
        cache = b
        scanH = 60 * d
        scan.shader = LinearGradient(0f, 0f, 0f, scanH, Color.TRANSPARENT, Hud.a(Hud.CYAN, 0.10f), Shader.TileMode.CLAMP)
    }

    override fun onDraw(c: Canvas) {
        val b = cache ?: return
        c.drawBitmap(b, 0f, 0f, null)
        val sy = (tick.t * 0.08f % 1f) * height
        c.save(); c.translate(0f, sy - scanH); c.drawRect(0f, 0f, width.toFloat(), scanH, scan); c.restore()
    }
}

/** The reactor core: rotating rings, segmented arcs, voice bars and a glowing centre; nothing is allocated while drawing. */
class Reactor(ctx: Context) : View(ctx) {
    var mode = IDLE
    var level = 0f
    private var shown = 0f
    private val tick = Ticker(this)
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.BUTT }
    private val glow = Paint(Paint.ANTI_ALIAS_FLAG)
    private val core = Paint(Paint.ANTI_ALIAS_FLAG)
    private val hex = Path()
    private val ticks = FloatArray(60 * 4)
    private val bars = FloatArray(48 * 4)
    private var glowFor = -1; private var coreFor = -1; private var sizeFor = 0f
    init { isClickable = true; contentDescription = "Talk to Jarvis" }
    override fun onAttachedToWindow() { super.onAttachedToWindow(); tick.start() }
    override fun onDetachedFromWindow() { tick.stop(); super.onDetachedFromWindow() }
    fun stop() = tick.stop()

    override fun onDraw(c: Canvas) {
        val t = tick.t
        val cx = width / 2f; val cy = height / 2f; val R = minOf(cx, cy) * 0.97f
        val col = when (mode) { LISTENING -> Hud.TEAL; THINKING -> Hud.AMBER; else -> Hud.CYAN }
        val speed = if (mode == THINKING) 4f else 1f
        val target = when (mode) {
            LISTENING -> level
            SPEAKING -> 0.35f + 0.35f * (0.5f + 0.5f * sin(t * 11f)) * (0.6f + 0.4f * sin(t * 3.7f))
            else -> 0.06f
        }
        shown += (target - shown) * 0.3f
        // Gradients are made once per colour and size, then only their brightness changes.
        if (glowFor != col || sizeFor != R) {
            glow.shader = RadialGradient(cx, cy, R, intArrayOf(Hud.a(col, 0.42f), Hud.a(col, 0.06f), Color.TRANSPARENT), floatArrayOf(0f, 0.6f, 1f), Shader.TileMode.CLAMP)
            core.shader = RadialGradient(0f, 0f, 1f, intArrayOf(Color.WHITE, Hud.a(col, 0.95f), Hud.a(col, 0f)), floatArrayOf(0f, 0.45f, 1f), Shader.TileMode.CLAMP)
            glowFor = col; coreFor = col; sizeFor = R
        }
        glow.alpha = (140 + 115 * shown).toInt().coerceIn(0, 255)
        c.drawCircle(cx, cy, R, glow)

        // 1. outer tick ring (one drawLines call)
        c.save(); c.rotate(t * 6f * speed, cx, cy)
        var k = 0
        for (i in 0 until 60) {
            val a = i * (Math.PI / 30); val r2 = R * (if (i % 5 == 0) 0.88f else 0.93f)
            ticks[k++] = cx + R * 0.97f * cos(a).toFloat(); ticks[k++] = cy + R * 0.97f * sin(a).toFloat()
            ticks[k++] = cx + r2 * cos(a).toFloat(); ticks[k++] = cy + r2 * sin(a).toFloat()
        }
        stroke.color = Hud.a(col, 0.6f); stroke.strokeWidth = R * 0.01f
        c.drawLines(ticks, stroke)
        c.restore()

        // 2. three heavy arcs
        stroke.color = Hud.a(col, 0.85f); stroke.strokeWidth = R * 0.045f
        val r2 = R * 0.82f
        for (j in 0 until 3) c.drawArc(cx - r2, cy - r2, cx + r2, cy + r2, -t * 30f * speed + j * 120f, 78f, false, stroke)

        // 3. dashed ring
        stroke.color = Hud.a(col, 0.55f); stroke.strokeWidth = R * 0.03f
        val r3 = R * 0.69f
        for (j in 0 until 12) c.drawArc(cx - r3, cy - r3, cx + r3, cy + r3, t * 20f * speed + j * 30f, 16f, false, stroke)

        // 4. voice bars (one drawLines call)
        k = 0
        val r0 = R * 0.5f
        for (i in 0 until 48) {
            val a = i * (Math.PI / 24)
            val len = R * (0.03f + 0.11f * shown * (0.5f + 0.5f * sin(i * 1.7f + t * 9f)))
            bars[k++] = cx + r0 * cos(a).toFloat(); bars[k++] = cy + r0 * sin(a).toFloat()
            bars[k++] = cx + (r0 + len) * cos(a).toFloat(); bars[k++] = cy + (r0 + len) * sin(a).toFloat()
        }
        stroke.color = Hud.a(col, 0.35f + 0.6f * shown); stroke.strokeWidth = R * 0.016f
        c.drawLines(bars, stroke)

        // 5. hexagon and core
        hex.rewind()
        val rh = R * 0.4f
        for (j in 0..6) {
            val a = Math.toRadians(j * 60.0 + t * 12f * speed)
            val px = cx + rh * cos(a).toFloat(); val py = cy + rh * sin(a).toFloat()
            if (j == 0) hex.moveTo(px, py) else hex.lineTo(px, py)
        }
        stroke.color = Hud.a(col, 0.75f); stroke.strokeWidth = R * 0.012f
        c.drawPath(hex, stroke)
        val cr = R * (0.26f + 0.05f * shown + 0.01f * sin(t * 2f))
        c.save(); c.translate(cx, cy); c.scale(cr, cr); c.drawCircle(0f, 0f, 1f, core); c.restore()
        stroke.color = Hud.a(Color.WHITE, 0.8f); stroke.strokeWidth = R * 0.01f
        c.drawCircle(cx, cy, R * 0.16f, stroke)
    }

    companion object { const val IDLE = 0; const val LISTENING = 1; const val THINKING = 2; const val SPEAKING = 3 }
}
