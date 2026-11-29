package com.tanush.stashr.hub.ui

import android.animation.ValueAnimator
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

/** The backdrop: faint grid, a vignette, a slow scan line and corner brackets. */
class HudBackdrop(ctx: Context) : View(ctx) {
    private val d = ctx.resources.displayMetrics.density
    private val grid = Paint().apply { color = Hud.a(Hud.CYAN, 0.05f); strokeWidth = 1f }
    private val bracket = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Hud.a(Hud.CYAN, 0.55f); strokeWidth = 2 * d; style = Paint.Style.STROKE }
    private val scan = Paint()
    private val vignette = Paint()
    private var t = 0f
    private val anim = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 1000; repeatCount = ValueAnimator.INFINITE
        addUpdateListener { t += 0.016f; invalidate() }
    }
    override fun onAttachedToWindow() { super.onAttachedToWindow(); anim.start() }
    override fun onDetachedFromWindow() { anim.cancel(); super.onDetachedFromWindow() }

    override fun onDraw(c: Canvas) {
        val w = width.toFloat(); val h = height.toFloat()
        c.drawColor(Hud.BG)
        val step = 36 * d
        var x = 0f; while (x < w) { c.drawLine(x, 0f, x, h, grid); x += step }
        var y = 0f; while (y < h) { c.drawLine(0f, y, w, y, grid); y += step }
        vignette.shader = RadialGradient(w / 2, h * 0.38f, maxOf(w, h) * 0.75f, intArrayOf(Hud.a(Hud.CYAN, 0.10f), Color.TRANSPARENT, Color.argb(200, 0, 0, 0)), floatArrayOf(0f, 0.55f, 1f), Shader.TileMode.CLAMP)
        c.drawRect(0f, 0f, w, h, vignette)
        val sy = (t * 0.08f % 1f) * h
        scan.shader = LinearGradient(0f, sy - 60 * d, 0f, sy, Color.TRANSPARENT, Hud.a(Hud.CYAN, 0.10f), Shader.TileMode.CLAMP)
        c.drawRect(0f, sy - 60 * d, w, sy, scan)
        val m = 14 * d; val l = 36 * d
        val p = Path().apply {
            moveTo(m, m + l); lineTo(m, m); lineTo(m + l, m)
            moveTo(w - m - l, m); lineTo(w - m, m); lineTo(w - m, m + l)
            moveTo(m, h - m - l); lineTo(m, h - m); lineTo(m + l, h - m)
            moveTo(w - m - l, h - m); lineTo(w - m, h - m); lineTo(w - m, h - m - l)
        }
        c.drawPath(p, bracket)
    }
}

/** The reactor core: rotating rings, segmented arcs, voice bars and a glowing centre. Same states as before. */
class Reactor(ctx: Context) : View(ctx) {
    var mode = IDLE
    var level = 0f
    private var t = 0f
    private var shown = 0f                                         // smoothed voice level
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.BUTT }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val anim = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 1000; repeatCount = ValueAnimator.INFINITE
        addUpdateListener { t += 0.016f; invalidate() }
    }
    init { isClickable = true; contentDescription = "Talk to Jarvis" }
    override fun onAttachedToWindow() { super.onAttachedToWindow(); anim.start() }
    override fun onDetachedFromWindow() { anim.cancel(); super.onDetachedFromWindow() }
    fun stop() = anim.cancel()

    override fun onDraw(c: Canvas) {
        val cx = width / 2f; val cy = height / 2f; val R = minOf(cx, cy) * 0.97f
        val col = when (mode) { LISTENING -> Hud.TEAL; THINKING -> Hud.AMBER; else -> Hud.CYAN }
        val speed = if (mode == THINKING) 4f else 1f
        val target = when (mode) {
            LISTENING -> level
            SPEAKING -> 0.35f + 0.35f * (0.5f + 0.5f * sin(t * 11f)) * (0.6f + 0.4f * sin(t * 3.7f))
            else -> 0.06f
        }
        shown += (target - shown) * 0.25f

        // halo
        fill.shader = RadialGradient(cx, cy, R, intArrayOf(Hud.a(col, 0.22f + 0.2f * shown), Hud.a(col, 0.05f), Color.TRANSPARENT), floatArrayOf(0f, 0.6f, 1f), Shader.TileMode.CLAMP)
        c.drawCircle(cx, cy, R, fill)
        fill.shader = null

        // 1. outer tick ring
        c.save(); c.rotate(t * 6f * speed, cx, cy)
        for (i in 0 until 120) {
            val long = i % 10 == 0
            stroke.color = Hud.a(col, if (long) 0.9f else 0.4f); stroke.strokeWidth = R * (if (long) 0.012f else 0.006f)
            val a = Math.toRadians(i * 3.0); val r1 = R * 0.97f; val r2 = R * (if (long) 0.89f else 0.93f)
            c.drawLine(cx + r1 * cos(a).toFloat(), cy + r1 * sin(a).toFloat(), cx + r2 * cos(a).toFloat(), cy + r2 * sin(a).toFloat(), stroke)
        }
        c.restore()

        // 2. three heavy arcs, turning the other way
        stroke.color = Hud.a(col, 0.85f); stroke.strokeWidth = R * 0.045f
        val r2 = R * 0.82f
        for (k in 0 until 3) c.drawArc(cx - r2, cy - r2, cx + r2, cy + r2, -t * 30f * speed + k * 120f, 78f, false, stroke)
        stroke.color = Hud.a(col, 0.3f); stroke.strokeWidth = R * 0.008f
        val r2b = R * 0.765f
        c.drawCircle(cx, cy, r2b, stroke)

        // 3. dashed ring
        stroke.color = Hud.a(col, 0.6f); stroke.strokeWidth = R * 0.03f
        val r3 = R * 0.69f
        for (k in 0 until 24) c.drawArc(cx - r3, cy - r3, cx + r3, cy + r3, t * 20f * speed + k * 15f, 9f, false, stroke)

        // 4. voice bars
        stroke.strokeWidth = R * 0.016f
        for (i in 0 until 72) {
            val a = Math.toRadians(i * 5.0)
            val wob = 0.5f + 0.5f * sin(i * 1.7f + t * 9f)
            val len = R * (0.03f + 0.11f * shown * wob)
            stroke.color = Hud.a(col, 0.35f + 0.6f * shown)
            val r0 = R * 0.5f
            c.drawLine(cx + r0 * cos(a).toFloat(), cy + r0 * sin(a).toFloat(), cx + (r0 + len) * cos(a).toFloat(), cy + (r0 + len) * sin(a).toFloat(), stroke)
        }

        // 5. hexagon frame and core
        val hex = Path(); val rh = R * 0.4f
        for (k in 0..6) {
            val a = Math.toRadians(k * 60.0 + t * 12f * speed)
            val px = cx + rh * cos(a).toFloat(); val py = cy + rh * sin(a).toFloat()
            if (k == 0) hex.moveTo(px, py) else hex.lineTo(px, py)
        }
        stroke.color = Hud.a(col, 0.75f); stroke.strokeWidth = R * 0.012f
        c.drawPath(hex, stroke)
        val core = R * (0.26f + 0.05f * shown + 0.01f * sin(t * 2f))
        fill.shader = RadialGradient(cx, cy, core, intArrayOf(Color.WHITE, Hud.a(col, 0.95f), Hud.a(col, 0.0f)), floatArrayOf(0f, 0.45f, 1f), Shader.TileMode.CLAMP)
        c.drawCircle(cx, cy, core, fill)
        fill.shader = null
        stroke.color = Hud.a(Color.WHITE, 0.8f); stroke.strokeWidth = R * 0.01f
        c.drawCircle(cx, cy, R * 0.16f, stroke)
    }

    companion object { const val IDLE = 0; const val LISTENING = 1; const val THINKING = 2; const val SPEAKING = 3 }
}
