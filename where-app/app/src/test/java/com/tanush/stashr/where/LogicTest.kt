package com.tanush.stashr.where

import com.tanush.stashr.where.core.Logic
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LogicTest {
    @Test fun theServerCanStartAndStopTheRoomModelThroughAnAnswer() {
        assertEquals(true, Logic.parseAnswer(JSONObject("""{"state":"home","roomOn":true}""")).roomOn)
        assertEquals(false, Logic.parseAnswer(JSONObject("""{"state":"home","roomOn":false}""")).roomOn)
        assertNull(Logic.parseAnswer(JSONObject("""{"state":"home"}""")).roomOn)          // an older server says nothing: the phone keeps its own choice
        assertEquals(true, Logic.parseAnswer(JSONObject("""{"state":"away","placeOn":true}""")).placeOn)
        assertEquals(false, Logic.parseAnswer(JSONObject("""{"state":"away","placeOn":false}""")).placeOn)
        assertNull(Logic.parseAnswer(JSONObject("""{"state":"away"}""")).placeOn)         // an older server says nothing: the phone keeps its own choice (off)
        assertEquals(false, Logic.parseAnswer(JSONObject("""{"state":"home","roomAuto":false}""")).roomAuto)
        assertNull(Logic.parseAnswer(JSONObject("""{"state":"home"}""")).roomAuto)
    }

    @Test fun pushIsDroppedOnlyWhenTheServerWasJustCalled() {
        assertTrue(Logic.pushWorthIt(5 * 60_000, false))
        assertFalse(Logic.pushWorthIt(30_000, false))
        assertTrue(Logic.pushWorthIt(30_000, true))
        assertFalse(Logic.pushWorthIt(5_000, true))
    }

    @Test fun delayIsClamped() {
        assertEquals(900, Logic.clampDelay(null))
        assertEquals(900, Logic.clampDelay(0))
        assertEquals(60, Logic.clampDelay(5))
        assertEquals(300, Logic.clampDelay(300))
        assertEquals(3600, Logic.clampDelay(99999))        // the longest, for a resting phone whose routine says the person stays
        assertEquals(1800, Logic.clampDelay(1800))
    }

    @Test fun liveDelayIsFiveToThirtySeconds() {
        assertEquals(8, Logic.clampDelay(null, true))
        assertEquals(8, Logic.clampDelay(0, true))
        assertEquals(5, Logic.clampDelay(1, true))
        assertEquals(8, Logic.clampDelay(8, true))
        assertEquals(30, Logic.clampDelay(600, true))
        // not live: the old 1 to 30 minutes
        assertEquals(60, Logic.clampDelay(8, false))
        assertEquals(900, Logic.clampDelay(null, false))
        assertEquals(3600, Logic.clampDelay(9999, false))
    }

    @Test fun preciseFlagIsParsed() {
        // near one of the family's places during an arrive/leave time the server asks for a real fix every check
        assertEquals(true, Logic.parseAnswer(JSONObject("""{"ok":true,"state":"away","precise":true,"nextCheckSec":180}""")).precise)
        assertEquals(false, Logic.parseAnswer(JSONObject("""{"ok":true,"state":"away","nextCheckSec":900}""")).precise)
        // an older server never sends it: that means no
        assertEquals(false, Logic.parseAnswer(JSONObject("""{"ok":true,"state":"home"}""")).precise)
    }

    @Test fun liveFlagIsParsed() {
        assertEquals(true, Logic.parseAnswer(JSONObject("""{"ok":true,"state":"coming","live":true,"nextCheckSec":8}""")).live)
        assertEquals(false, Logic.parseAnswer(JSONObject("""{"ok":true,"state":"home"}""")).live)
    }

    @Test fun answerIsParsed() {
        val a = Logic.parseAnswer(JSONObject("""{"ok":true,"state":"coming","distanceKm":12.4,"etaMinutes":25,"nextCheckSec":120,"home":{"set":true},"notices":[{"id":"n1","text":"Open the door"},{"id":"n2","text":" "}]}"""))
        assertEquals("coming", a.state); assertEquals(12.4, a.distanceKm!!, 0.001); assertEquals(25, a.etaMinutes); assertEquals(120, a.nextCheckSec)
        assertEquals(listOf("n1" to "Open the door"), a.notices); assertTrue(a.homeSet)
        val b = Logic.parseAnswer(JSONObject("""{"ok":true,"state":"unset","home":{"set":false}}"""))
        assertNull(b.distanceKm); assertNull(b.nextCheckSec); assertFalse(b.homeSet); assertTrue(b.notices.isEmpty())
    }

    @Test fun statusInFriendlyWords() {
        assertEquals("At home", Logic.statusText("home", 0.0, null))
        assertEquals("12.4 km from home · about 25 min away", Logic.statusText("coming", 12.4, 25))
        assertEquals("30.0 km from home", Logic.statusText("away", 30.0, null))
        assertEquals("Home location not set on Stashr yet", Logic.statusText("unset", null, null))
        assertEquals("2 h 5 min", Logic.minutes(125))
    }

    @Test fun passiveFixesNeedMovementAndTime() {
        assertTrue(Logic.passiveWorthUploading(500.0, 3 * 60_000))
        assertFalse(Logic.passiveWorthUploading(100.0, 10 * 60_000))
        assertFalse(Logic.passiveWorthUploading(900.0, 60_000))
        assertTrue(Logic.passiveWorthUploading(null, 3 * 60_000))
    }

    @Test fun distanceAndCode() {
        assertEquals(1112.0, Logic.distanceM(28.0, 77.0, 28.01, 77.0), 5.0)
        assertEquals("ABCD1234", Logic.cleanCode("abcd 1234 xyz"))
    }

    @Test fun sameCallRules() {
        val min = 60_000L
        // same access point, upload 3 h ago: still here
        assertTrue(Logic.shouldSendSame(true, 180 * min, null, false, 20 * min))
        // same access point but the last upload is 7 h old: take a real fix
        assertFalse(Logic.shouldSendSame(true, 7 * 60 * min, null, false, 20 * min))
        // live mode never says "same"
        assertFalse(Logic.shouldSendSame(true, 5 * min, 0.0, true, 1 * min))
        // different access point: only a near fix (<= 40 m) with a recent upload counts
        assertTrue(Logic.shouldSendSame(false, 10 * min, 25.0, false, 10 * min))
        assertFalse(Logic.shouldSendSame(false, 10 * min, 80.0, false, 10 * min))
        assertFalse(Logic.shouldSendSame(false, 30 * min, 10.0, false, 10 * min))
        // a real fix must go out at least every 25 minutes
        assertFalse(Logic.shouldSendSame(false, 15 * min, 10.0, false, 26 * min))
        // never uploaded: nothing to be "the same" as
        assertFalse(Logic.shouldSendSame(true, 0, null, false, 0))
    }

    @Test fun lowBatteryDoublesTheDelay() {
        assertEquals(1200, Logic.batteryDelay(15, false, false, 600))
        assertEquals(1800, Logic.batteryDelay(10, false, false, 1500))
        assertEquals(3600, Logic.batteryDelay(10, false, false, 3600))      // a long sleep the server chose is not shortened by a low battery
        assertEquals(3600, Logic.batteryDelay(70, false, false, 3600, powerSave = true))
        assertEquals(1200, Logic.batteryDelay(20, false, false, 600))      // 20% counts as low now
        assertEquals(600, Logic.batteryDelay(21, false, false, 600))
        assertEquals(600, Logic.batteryDelay(10, true, false, 600))     // charging
        assertEquals(8, Logic.batteryDelay(5, false, true, 8))           // live mode is left alone
        assertEquals(600, Logic.batteryDelay(-1, false, false, 600))     // unknown level
    }

    @Test fun nearATimedPlaceTheServerMayAskEvery30Seconds() {
        assertEquals(30, Logic.clampDelay(30, false, true))
        assertEquals(60, Logic.clampDelay(30, false, false))      // normally 60 seconds is the least
        assertEquals(30, Logic.clampDelay(5, false, true))
        assertEquals(8, Logic.clampDelay(null, true, true))       // live mode is unchanged
        assertEquals(Logic.DEFAULT_DELAY_SEC, Logic.clampDelay(null, false, true))
    }

    @Test fun lastLocationGoesOutOnceWhenTheBatteryIsLow() {
        assertEquals(true, Logic.finalFixDue(20, false, false, false))
        assertEquals(false, Logic.finalFixDue(20, false, false, true))      // already sent in this spell
        assertEquals(false, Logic.finalFixDue(21, false, false, false))
        assertEquals(false, Logic.finalFixDue(10, true, false, false))      // charging
        assertEquals(false, Logic.finalFixDue(10, false, true, false))      // live mode
        assertEquals(false, Logic.lowSpellOver(25, false))
        assertEquals(true, Logic.lowSpellOver(30, false))
        assertEquals(true, Logic.lowSpellOver(5, true))
    }

    @Test fun aWifiChangeAsksForAFixUnlessBatteryIsLowOrOneJustWentOut() {
        assertEquals(true, Logic.wifiTriggerWorthIt(60, false, 120_000))
        assertEquals(false, Logic.wifiTriggerWorthIt(60, false, 30_000))     // debounce: Wi-Fi flaps
        assertEquals(false, Logic.wifiTriggerWorthIt(15, false, 600_000))    // low battery
        assertEquals(true, Logic.wifiTriggerWorthIt(15, true, 600_000))      // charging
    }

    @Test fun bssidPlaceholdersAreIgnored() {
        assertEquals("", Logic.usableBssid(null))
        assertEquals("", Logic.usableBssid("02:00:00:00:00:00"))
        assertEquals("", Logic.usableBssid("00:00:00:00:00:00"))
        assertEquals("aa:bb:cc:dd:ee:ff", Logic.usableBssid(" AA:BB:CC:DD:EE:FF "))
    }

    // ---- battery: IDLE (no request of its own) vs ACTIVE (close watch) ----
    private val now = 1_000_000_000L

    @Test fun aPhoneAtHomeOrAtTheOfficeMakesNoLocationRequestOfItsOwn() {
        assertEquals(Logic.Mode.IDLE, Logic.mode("home", false, false, 0, now, 80, false, false))
        assertEquals(Logic.Mode.IDLE, Logic.mode("away", false, false, 0, now, 80, false, false))
        assertEquals(Logic.Mode.IDLE, Logic.mode("unset", false, false, 0, now, 80, false, false))
    }

    @Test fun headingHomeTheLiveMapAndANearbyPlaceListenClosely() {
        assertEquals(Logic.Mode.ACTIVE, Logic.mode("coming", false, false, 0, now, 80, false, false))
        assertEquals(Logic.Mode.ACTIVE, Logic.mode("home", true, false, 0, now, 80, false, false))
        assertEquals(Logic.Mode.ACTIVE, Logic.mode("away", false, true, 0, now, 80, false, false))
    }

    @Test fun justMovingListensForTenMinutesThenGoesQuietAgain() {
        assertEquals(Logic.Mode.ACTIVE, Logic.mode("away", false, false, now + 60_000, now, 80, false, false))
        assertEquals(Logic.Mode.IDLE, Logic.mode("away", false, false, now - 1, now, 80, false, false))
    }

    @Test fun aLowBatteryOrBatterySaverStaysQuietExceptWhenHeadingHome() {
        assertEquals(Logic.Mode.IDLE, Logic.mode("away", false, true, now + 60_000, now, 15, false, false))
        assertEquals(Logic.Mode.IDLE, Logic.mode("away", false, false, now + 60_000, now, 70, false, true))
        assertEquals(Logic.Mode.ACTIVE, Logic.mode("coming", false, false, 0, now, 15, false, true))
        assertEquals(Logic.Mode.ACTIVE, Logic.mode("away", false, false, now + 60_000, now, 70, true, true))   // charging: battery saver does not matter
    }

    @Test fun theActiveRateFollowsHowCloseHomeIs() {
        assertEquals(30_000L, Logic.activeIntervalMs("coming", false, 60))
        assertEquals(300_000L, Logic.activeIntervalMs("coming", false, 900))
        assertEquals(120_000L, Logic.activeIntervalMs("away", false, 600))
        assertEquals(10_000L, Logic.activeIntervalMs("away", true, 600))
        assertEquals(60f, Logic.activeMinDistanceM("coming", false))
    }

    @Test fun batterySaverLooksAHalfLessOftenButNeverWhenHeadingHome() {
        assertEquals(900, Logic.batteryDelay(70, false, false, 600, powerSave = true))
        assertEquals(600, Logic.batteryDelay(70, false, false, 600, powerSave = true, coming = true))
        assertEquals(600, Logic.batteryDelay(70, true, false, 600, powerSave = true))
        assertEquals(1200, Logic.batteryDelay(15, false, false, 600, powerSave = true))
    }

    // ---- arrival time ----

    @Test fun theArrivalTimeCountsDownBetweenAnswers() {
        assertEquals(20, Logic.etaLeft(20, now, now + 30_000))
        assertEquals(15, Logic.etaLeft(20, now, now + 5 * 60_000))
        assertEquals(1, Logic.etaLeft(20, now, now + 45 * 60_000))     // never below 1 while still out
        assertEquals(20, Logic.etaLeft(20, 0, now))                    // no answer time known: as said
        assertNull(Logic.etaLeft(null, now, now))
    }

    @Test fun aFreshFixIsReusedForSecondsWhenMovingAndMinutesWhenStill() {
        assertEquals(30_000L, Logic.reuseFixMs(14f, false))
        assertEquals(30_000L, Logic.reuseFixMs(0f, true))
        assertEquals(Logic.REUSE_FIX_MS, Logic.reuseFixMs(0f, false))
    }

    @Test fun onTheWayHomePassiveFixesGoOutSoonerAndSmaller() {
        assertFalse(Logic.passiveWorthUploading(200.0, 60_000, false))
        assertTrue(Logic.passiveWorthUploading(200.0, 60_000, true))
        assertFalse(Logic.passiveWorthUploading(100.0, 60_000, true))
        assertFalse(Logic.passiveWorthUploading(500.0, 30_000, true))
    }

    // ---- what the phone itself knows: activity, glitches, milestones, battery use, trail ----

    @Test fun stillStaysQuietAndDrivingStaysCloseWhateverTheClockSays() {
        assertEquals(Logic.Mode.IDLE, Logic.mode("away", false, false, now + 600_000, now, 80, false, false, Logic.ACT_STILL))
        assertEquals(Logic.Mode.ACTIVE, Logic.mode("away", false, false, 0, now, 80, false, false, Logic.ACT_DRIVE))
        assertEquals(Logic.Mode.IDLE, Logic.mode("away", false, false, 0, now, 15, false, false, Logic.ACT_DRIVE))        // a nearly empty phone does not follow the drive
        assertEquals(Logic.Mode.ACTIVE, Logic.mode("coming", false, false, 0, now, 80, false, false, Logic.ACT_STILL))     // heading home beats "still" (a red light)
        assertEquals(Logic.Mode.ACTIVE, Logic.mode("away", false, true, 0, now, 80, false, false, Logic.ACT_STILL))        // near a place with a time: always
    }

    @Test fun aGlitchIsThrownAwayButARealDriveIsKept() {
        assertFalse(Logic.fixPlausible(2500f, null, 0, false))                    // 2.5 km accuracy: useless
        assertTrue(Logic.fixPlausible(2500f, null, 0, true))                      // unless it was asked for by force
        assertFalse(Logic.fixPlausible(300f, 8000.0, 30_000, false))              // 8 km in 30 s with a 300 m fix
        assertTrue(Logic.fixPlausible(20f, 8000.0, 30_000, false))                // a good fix is believed
        assertTrue(Logic.fixPlausible(300f, 1500.0, 60_000, false))               // 90 km/h
        assertTrue(Logic.fixPlausible(300f, 8000.0, 3_600_000, false))            // a long gap
    }

    @Test fun aMilestoneCrossedAsksForAFreshFix() {
        assertTrue(Logic.milestoneCrossed(16, 15))
        assertTrue(Logic.milestoneCrossed(7, 4))
        assertFalse(Logic.milestoneCrossed(14, 12))
        assertFalse(Logic.milestoneCrossed(null, 3))
        assertTrue(Logic.passiveWorthUploading(10.0, 30_000, true, true))        // a milestone: even a tiny move after 20 s
        assertFalse(Logic.passiveWorthUploading(10.0, 10_000, true, true))
        assertFalse(Logic.passiveWorthUploading(10.0, 60_000, true, false))
    }

    @Test fun batteryUseIsMeasuredOverAtLeastHalfAnHour() {
        assertNull(Logic.drainPerHour(80, now, 79, now + 10 * 60_000))            // too short
        assertEquals(2f, Logic.drainPerHour(80, now, 78, now + 3_600_000)!!, 0.01f)
        assertNull(Logic.drainPerHour(80, now, 85, now + 3_600_000))              // it was charged in between
        assertNull(Logic.drainPerHour(-1, 0, 50, now))
    }

    @Test fun theTrailKeepsDistinctPointsOldestFirstAndSendsOnlyTheOlderOnes() {
        var t = ""
        t = com.tanush.stashr.where.core.Trail.add(t, 28.7, 77.2, 20f, 1_000_000)
        t = com.tanush.stashr.where.core.Trail.add(t, 28.70001, 77.2, 20f, 1_010_000)       // same place 10 s later: not kept
        t = com.tanush.stashr.where.core.Trail.add(t, 28.69, 77.2, 20f, 1_100_000)
        t = com.tanush.stashr.where.core.Trail.add(t, 28.68, 77.2, 20f, 1_050_000)          // older than the last: not kept
        assertEquals(2, t.lines().size)
        assertEquals(1, com.tanush.stashr.where.core.Trail.toJson(t, 1_100_000).length())   // the point at the upload's own time stays out
        assertEquals(2, com.tanush.stashr.where.core.Trail.toJson(t, 2_000_000).length())
        var many = ""
        for (i in 1..(com.tanush.stashr.where.core.Trail.MAX + 10)) many = com.tanush.stashr.where.core.Trail.add(many, 28.0 + i * 0.0001, 77.2, 20f, 1_000_000L + i * 120_000L)
        assertEquals(com.tanush.stashr.where.core.Trail.MAX, many.lines().size)
    }

    @Test fun theAnswerCarriesHomeForTheGeofence() {
        val a = Logic.parseAnswer(JSONObject("""{"state":"away","home":{"set":true,"lat":28.6139,"lon":77.209,"radius":200}}"""))
        assertEquals(28.6139, a.homeLat!!, 1e-9); assertEquals(200, a.homeRadius)
        assertNull(Logic.parseAnswer(JSONObject("""{"state":"away","home":{"set":false}}""")).homeLat)
    }

    @Test fun cyclingKeepsTheCloseWatchAndAnOldActivityIsForgotten() {
        assertEquals(Logic.Mode.ACTIVE, Logic.mode("away", false, false, 0, now, 80, false, false, Logic.ACT_BIKE))
        assertEquals(Logic.ACT_DRIVE, Logic.activityNow(Logic.ACT_DRIVE, now - 60_000, now))
        assertEquals("", Logic.activityNow(Logic.ACT_DRIVE, now - 4 * 3600_000L, now))      // a missed "still" cannot keep it on for hours
        assertEquals("", Logic.activityNow("", now, now))
    }
}
