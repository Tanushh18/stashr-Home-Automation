package com.tanush.stashr.hub

import com.tanush.stashr.hub.voice.WakeGate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WakeGateTest {
    /** Feeds scores 80 ms apart from `start`; returns the indexes of the frames that woke Jarvis. */
    private fun run(g: WakeGate, scores: List<Float>, start: Long = 10_000L): List<Int> =
        scores.mapIndexedNotNull { i, s -> if (g.feed(s, start + i * 80L)) i else null }

    @Test fun strictIsTheDefaultAndNeedsARunOfHighFrames() {
        val g = WakeGate()
        assertEquals(WakeGate.Level.STRICT, g.level)
        // A TV voice or a similar word: one or two frames over the line, never three in a row.
        assertEquals(emptyList<Int>(), run(g, listOf(0.1f, 0.7f, 0.2f, 0.65f, 0.62f, 0.1f, 0.4f, 0.59f, 0.59f, 0.59f)))
        // A real "Hey Jarvis": several frames in a row.
        assertEquals(listOf(4), run(WakeGate(), listOf(0.1f, 0.3f, 0.61f, 0.8f, 0.9f, 0.95f, 0.9f)))
        // One frame at the very top is enough.
        assertEquals(listOf(1), run(WakeGate(), listOf(0.2f, 0.95f, 0.1f)))
    }

    @Test fun oldLooseScoresNoLongerWake() {
        // The old rule (two frames over 0.3, or one over 0.55) woke on these; Strict and Balanced do not.
        val tv = listOf(0.35f, 0.4f, 0.2f, 0.58f, 0.1f)
        assertEquals(emptyList<Int>(), run(WakeGate(WakeGate.Level.STRICT), tv))
        assertEquals(emptyList<Int>(), run(WakeGate(WakeGate.Level.BALANCED), tv))
        assertEquals(listOf(1), run(WakeGate(WakeGate.Level.RELAXED), tv))
    }

    @Test fun oneHeyJarvisIsOneWake() {
        val g = WakeGate(WakeGate.Level.BALANCED)
        // The same words keep scoring for a second: one wake, then nothing until the cooldown has passed.
        val long = List(20) { 0.9f }
        assertEquals(listOf(0), run(g, long))
        // 3 s later it may wake again.
        assertTrue(g.feed(0.9f, 10_000L + WakeGate.DEBOUNCE_MS + 100))
    }

    @Test fun jarvisOwnVoiceNeverWakesIt() {
        val g = WakeGate(WakeGate.Level.RELAXED)
        g.hold(10_000L + 2_000L)                      // Jarvis speaks until 12 s (+ guard)
        assertEquals(emptyList<Int>(), run(g, List(20) { 0.99f }))
        // A frame over the line while held does not count toward the run: two more are needed after the hold.
        assertFalse(g.feed(0.5f, 11_960L))
        assertFalse(g.feed(0.5f, 12_040L))
        assertTrue(g.feed(0.5f, 12_120L))
    }

    @Test fun levelsCycleAndParse() {
        assertEquals(WakeGate.Level.BALANCED, WakeGate.Level.of("balanced"))
        assertEquals(WakeGate.Level.STRICT, WakeGate.Level.of(null))
        assertEquals(WakeGate.Level.STRICT, WakeGate.Level.of("nonsense"))
        assertEquals(WakeGate.Level.BALANCED, WakeGate.Level.RELAXED.next())
        assertEquals(WakeGate.Level.RELAXED, WakeGate.Level.STRICT.next())
    }

    @Test fun adbTuningOverridesTheLevel() {
        val g = WakeGate()
        g.threshold = 0.2f; g.strong = 0.5f
        assertEquals(listOf(1), run(g, listOf(0.1f, 0.55f)))
    }

    @Test fun whyNotListening() {
        fun r(tablet: Boolean = false, on: Boolean = true, jarvis: Boolean = true, mic: Boolean = true, screenOnly: Boolean = false,
              screen: Boolean = true, pct: Int = 80, charging: Boolean = false) = WakeGate.offReason(tablet, on, jarvis, mic, screenOnly, screen, pct, charging)
        assertNull(r())
        assertEquals("tablet mode", r(tablet = true))
        assertEquals("off", r(on = false))
        assertEquals("Jarvis is switched off", r(jarvis = false))
        assertEquals("no microphone permission", r(mic = false))
        assertEquals("resting (screen off)", r(screenOnly = true, screen = false))
        assertNull(r(screenOnly = false, screen = false))
        assertEquals("resting (battery low)", r(pct = 9))
        assertNull(r(pct = 9, charging = true))
        assertNull(r(pct = -1))                       // battery unknown: listen
    }
}
