package com.tanush.stashr.where

import com.tanush.stashr.where.core.Cost
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CostTest {
    @Test fun countersAddUpForTheDayAndStartAgainTomorrow() {
        var raw = ""
        raw = Cost.add(raw, "2026-11-22", "uploads", 1.0)
        raw = Cost.add(raw, "2026-11-22", "uploads", 1.0)
        raw = Cost.add(raw, "2026-11-22", "gpsFixes", 3.0)
        val m = Cost.parse(raw, "2026-11-22")
        assertEquals(2.0, m["uploads"]!!, 0.001); assertEquals(3.0, m["gpsFixes"]!!, 0.001)
        assertTrue(Cost.parse(raw, "2026-11-23").isEmpty())                       // another day: nothing carried over
        assertEquals(1.0, Cost.parse(Cost.add(raw, "2026-11-23", "uploads", 1.0), "2026-11-23")["uploads"]!!, 0.001)
    }

    @Test fun theEstimateGrowsWithWhatDrainsTheBattery() {
        val quiet = mapOf("uploads" to 10.0, "sames" to 50.0)
        val busy = mapOf("uploads" to 10.0, "sames" to 50.0, "activeSec" to 7200.0, "gpsFixes" to 40.0)
        assertTrue(Cost.estimateMah(busy) > Cost.estimateMah(quiet) + 10.0)
        assertEquals(10 * 0.03 + 50 * 0.02, Cost.estimateMah(quiet), 0.0001)
        assertEquals(0.0, Cost.estimateMah(emptyMap()), 0.0)
    }

    @Test fun garbageInTheStoredTextIsIgnored() {
        assertTrue(Cost.parse("nonsense;;x=y;day", "2026-11-22").isEmpty())
        assertEquals(5.0, Cost.parse("day=2026-11-22;uploads=5.00;bad=zzz", "2026-11-22")["uploads"]!!, 0.001)
    }
}
