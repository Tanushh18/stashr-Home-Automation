package com.tanush.stashr.where

import com.tanush.stashr.where.core.Logic
import com.tanush.stashr.where.core.Trail
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OfflineTest {
    @Test fun aPhoneOnTheMoveIsLookedAtEveryFiveMinutesAndAStillOneLessOften() {
        assertEquals(300, Logic.offlineDelaySec(80, false, false, true, 0))
        assertEquals(900, Logic.offlineDelaySec(80, false, false, false, 0))
        assertEquals(900, Logic.offlineDelaySec(80, false, false, false, 2))
        assertEquals(1800, Logic.offlineDelaySec(80, false, false, false, 3))
    }

    @Test fun aLowBatteryAndBatterySaverSlowItDownButNeverPastTheLongestDelay() {
        assertEquals(600, Logic.offlineDelaySec(15, false, false, true, 0))        // low battery: doubled
        assertEquals(1800, Logic.offlineDelaySec(15, false, false, false, 0))      // 900 doubled
        assertEquals(1800, Logic.offlineDelaySec(15, false, false, false, 5))      // 1800 doubled stops at the longest delay
        assertEquals(450, Logic.offlineDelaySec(80, false, true, true, 0))         // battery saver: half as long again
        assertEquals(300, Logic.offlineDelaySec(15, true, true, true, 0))          // charging changes nothing
    }

    @Test fun gpsIsNotWokenAtTenPercentOrLessOnBattery() {
        assertFalse(Logic.offlineGpsAllowed(10, false))
        assertFalse(Logic.offlineGpsAllowed(5, false))
        assertTrue(Logic.offlineGpsAllowed(11, false))
        assertTrue(Logic.offlineGpsAllowed(5, true))
        assertTrue(Logic.offlineGpsAllowed(-1, false))                               // battery unknown
    }

    @Test fun anOfflineTripIsKeptWholeAndOnlyTheNewPointsStayAfterAnUpload() {
        var t = ""
        for (i in 1..50) t = Trail.add(t, 28.0 + i * 0.001, 77.2, 20f, 1_000_000L + i * 120_000L)
        assertEquals(50, t.lines().size)
        assertEquals(50, Trail.toJson(t, 100_000_000L).length())
        val rest = Trail.dropUpTo(t, 1_000_000L + 30 * 120_000L)
        assertEquals(20, rest.lines().size)
        assertEquals("", Trail.dropUpTo(t, 100_000_000L))
    }
}
