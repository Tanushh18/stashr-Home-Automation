package com.tanush.stashr.where

import com.tanush.stashr.where.core.NoticeLogic
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NoticeLogicTest {
    private val me = "com.tanush.stashr.where"

    @Test fun whatIsShared() {
        assertTrue(NoticeLogic.shareable("com.whatsapp", me, false, false, "msg", false, "Papa", "Khana kha liya?"))
        assertFalse(NoticeLogic.shareable(me, me, false, false, null, false, "Connected", "home"))                     // Stashr's own
        assertFalse(NoticeLogic.shareable("com.spotify.music", me, true, false, "transport", false, "Song", "Artist"))   // ongoing music
        assertFalse(NoticeLogic.shareable("com.google.android.apps.maps", me, false, false, "navigation", false, "Turn left", ""))
        assertFalse(NoticeLogic.shareable("com.whatsapp", me, false, true, null, false, "3 new messages", ""))             // group summary
        assertFalse(NoticeLogic.shareable("com.bank", me, false, false, null, true, "Hidden", "x"))                       // private on lock screen
        assertFalse(NoticeLogic.shareable("android", me, false, false, null, false, "USB debugging", "on"))
        assertFalse(NoticeLogic.shareable("com.wifi", me, false, false, null, false, "Hotspot", "password: hunter22"))
        assertFalse(NoticeLogic.shareable("com.x", me, false, false, null, false, " ", ""))
    }

    @Test fun codesAndNumbersNeverLeave() {
        assertEquals("Your OTP is a code. Do not share.", NoticeLogic.clean("Your OTP is 482913. Do not share.", 140))
        assertEquals("a code is your verification code", NoticeLogic.clean("482913 is your verification code", 140))
        assertEquals("Card a long number used", NoticeLogic.clean("Card 4111 1111 1111 1111 used", 140))
        assertEquals("one line", NoticeLogic.clean("one\n  line", 140))
        assertEquals("abcd…", NoticeLogic.clean("abcdefgh", 5))
    }
}
