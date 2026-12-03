package com.tanush.stashr.smsservice

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class IdlePolicyTest {
    private val t0 = 1_000_000L

    @Test fun staysAwakeWhileThereWasRecentWork() {
        assertFalse(IdlePolicy.shouldStop(t0 + 10_000, t0, busy = false))
        assertFalse(IdlePolicy.shouldStop(t0 + IdlePolicy.IDLE_STOP_MS - 1, t0, busy = false))
    }

    @Test fun sleepsOnceTheQueueHasBeenEmptyLongEnough() {
        assertTrue(IdlePolicy.shouldStop(t0 + IdlePolicy.IDLE_STOP_MS, t0, busy = false))
        assertTrue(IdlePolicy.shouldStop(t0 + 10 * IdlePolicy.IDLE_STOP_MS, t0, busy = false))
    }

    @Test fun neverSleepsInTheMiddleOfASend() {
        assertFalse(IdlePolicy.shouldStop(t0 + 10 * IdlePolicy.IDLE_STOP_MS, t0, busy = true))
    }

    @Test fun checksOnceAMinuteWhileAsleep() {
        assertEquals(60_000L, IdlePolicy.nextCheckMs(null))
        assertEquals(60_000L, IdlePolicy.nextCheckMs(0))
        assertEquals(60_000L, IdlePolicy.nextCheckMs(-5))
        assertEquals(60_000L, IdlePolicy.nextCheckMs(3 * 3600))
        assertEquals(60_000L, IdlePolicy.nextCheckMs(60))
    }

    @Test fun wakesJustAfterASendingWindowOpensWhenItIsSoonerThanAMinute() {
        assertEquals(22_000L, IdlePolicy.nextCheckMs(20))
        assertEquals(3_000L, IdlePolicy.nextCheckMs(1))
        assertEquals(61_000L, IdlePolicy.nextCheckMs(59))
    }
}
