package com.tanush.stashr.smssync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SmsSyncPolicyTest {
    @Test fun startDateUsesIndiaMidnight() {
        // 2026-12-01 00:00 IST is 2026-11-30 18:30 UTC.
        assertEquals(1796063400000L, SmsSyncPolicy.startOfDayIst("2026-12-01"))
    }

    @Test fun cursorReadsWithFiveMinuteOverlapButNeverBeforeStartDate() {
        val start = SmsSyncPolicy.startOfDayIst("2026-12-01")
        assertEquals(start, SmsSyncPolicy.sinceMillis("2026-12-01", 0L))
        assertEquals(start, SmsSyncPolicy.sinceMillis("2026-12-01", start + 60_000L))
        assertEquals(start + 55 * 60_000L, SmsSyncPolicy.sinceMillis("2026-12-01", start + 60 * 60_000L))
    }

    @Test fun cursorOnlyMovesForward() {
        assertEquals(500L, SmsSyncPolicy.advanceCursor(400L, 500L, 450L))
        assertEquals(600L, SmsSyncPolicy.advanceCursor(400L, 500L, 600L))
    }

    @Test fun serverBatchesNeverExceedTwoHundredRows() {
        val batches = SmsSyncPolicy.batches((1..401).toList())
        assertEquals(listOf(200, 200, 1), batches.map { it.size })
        assertTrue(batches.flatten() == (1..401).toList())
        assertThrows(IllegalArgumentException::class.java) { SmsSyncPolicy.batches(listOf(1), 201) }
    }

    @Test fun rejectsMalformedStartDate() {
        assertThrows(IllegalArgumentException::class.java) { SmsSyncPolicy.startOfDayIst("not-a-date") }
    }
}
