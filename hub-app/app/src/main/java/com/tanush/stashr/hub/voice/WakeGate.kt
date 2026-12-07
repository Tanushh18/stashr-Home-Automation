package com.tanush.stashr.hub.voice

/**
 * When a "Hey Jarvis" score counts as a wake (Jarvis 2.0: strict, never from background talk). The on-device detector
 * (WakeWord.kt) scores every 80 ms frame 0..1; this decides:
 *  - a run of frames at or above the level's threshold (a real "Hey Jarvis" scores high for several frames in a row; a cough,
 *    a TV voice or a similar word for one or two at most), or one frame at the very top;
 *  - never twice within DEBOUNCE_MS (one "Hey Jarvis" keeps scoring for a second: one wake, not two);
 *  - never while Jarvis speaks or within GUARD_MS after (its own voice in the room is not the owner).
 * Pure (no Android), so it is unit-tested (WakeGateTest).
 */
class WakeGate(var level: Level = Level.STRICT) {
    /** How sure the detector must be. Strict is the default: a missed "Hey Jarvis" is said again; a false wake is not wanted. */
    enum class Level(val key: String, val label: String, val threshold: Float, val frames: Int, val strong: Float) {
        RELAXED("relaxed", "Relaxed", 0.35f, 2, 0.70f),
        BALANCED("balanced", "Balanced", 0.50f, 2, 0.85f),
        STRICT("strict", "Strict", 0.60f, 3, 0.93f);

        fun next(): Level = values()[(ordinal + 1) % values().size]

        companion object {
            fun of(key: String?): Level = values().firstOrNull { it.key == key } ?: STRICT
        }
    }

    /** Tuning from a computer (ShellWake over adb): replaces the level's numbers until the app restarts. */
    var threshold: Float? = null
    var strong: Float? = null

    private var hits = 0
    private var lastWake = 0L
    private var woke = false
    private var heldUntil = 0L

    /** No wake before `until` (ms): Jarvis is speaking, or has just stopped. */
    fun hold(until: Long) {
        if (until > heldUntil) heldUntil = until
        hits = 0
    }

    /** A new listening session: the run of frames starts again (the cooldown stays). */
    fun reset() { hits = 0 }

    /** One frame's score at `now` (ms). True when this frame is a wake. */
    fun feed(score: Float, now: Long): Boolean {
        if (now < heldUntil) { hits = 0; return false }
        val t = threshold ?: level.threshold
        val top = strong ?: level.strong
        hits = if (score >= t) hits + 1 else 0
        if (score < top && hits < level.frames) return false
        hits = 0
        if (woke && now - lastWake < DEBOUNCE_MS) return false
        woke = true
        lastWake = now
        return true
    }

    companion object {
        const val DEBOUNCE_MS = 3000L
        const val GUARD_MS = 1200L

        /**
         * Why "Hey Jarvis" is not listening, or null when it should listen. In order: tablet mode, the switch, Jarvis's master
         * switch, the microphone permission, the screen (only while it is on, when chosen), a low battery that is not charging.
         */
        fun offReason(tabletMode: Boolean, wakeOn: Boolean, jarvisOn: Boolean, micAllowed: Boolean, screenOnly: Boolean, screenOn: Boolean,
                      batteryPct: Int, charging: Boolean): String? = when {
            tabletMode -> "tablet mode"
            !wakeOn -> "off"
            !jarvisOn -> "Jarvis is switched off"
            !micAllowed -> "no microphone permission"
            screenOnly && !screenOn -> "resting (screen off)"
            batteryPct in 0 until LOW_BATTERY && !charging -> "resting (battery low)"
            else -> null
        }

        /** Below this battery level, unplugged, "Hey Jarvis" rests (tap the core to talk). */
        const val LOW_BATTERY = 15
    }
}
