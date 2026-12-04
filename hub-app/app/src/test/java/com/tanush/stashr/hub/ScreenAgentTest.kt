package com.tanush.stashr.hub

import com.tanush.stashr.hub.core.ScreenAgent
import com.tanush.stashr.hub.core.ScreenAgent.Quick
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ScreenAgentTest {
    private fun p(s: String, front: String = "") = ScreenAgent.parse(s, front)

    @Test fun nextAndPrevious() {
        assertEquals(Quick.Media("next"), p("next song"))
        assertEquals(Quick.Media("next"), p("Agla gaana"))
        assertEquals(Quick.Media("next"), p("skip"))
        assertEquals(Quick.Media("next"), p("skip this song"))
        assertEquals(Quick.Media("next"), p("play the next song"))
        assertEquals(Quick.Media("next"), p("Jarvis, next song."))
        assertEquals(Quick.Media("previous"), p("previous song"))
        assertEquals(Quick.Media("previous"), p("previous"))
        assertEquals(Quick.Media("previous"), p("pichla gaana"))
    }

    @Test fun pauseAndPlay() {
        assertEquals(Quick.Media("pause"), p("pause"))
        assertEquals(Quick.Media("pause"), p("gaana roko"))
        assertEquals(Quick.Media("pause"), p("stop the music"))
        assertEquals(Quick.Media("pause"), p("gaana band karo"))
        assertEquals(Quick.Media("play"), p("play"))
        assertEquals(Quick.Media("play"), p("resume"))
        assertEquals(Quick.Media("play"), p("play music"))         // a media word, not a search for "music"
        assertEquals(Quick.Media("play"), p("play the song"))
    }

    @Test fun volumeAndMute() {
        assertEquals(Quick.Media("volume_up"), p("volume badhao"))
        assertEquals(Quick.Media("volume_up"), p("volume up"))
        assertEquals(Quick.Media("volume_down"), p("awaaz kam karo"))
        assertEquals(Quick.Media("volume_down"), p("volume down please"))
        assertEquals(Quick.Media("mute"), p("mute"))
        assertEquals(Quick.Media("unmute"), p("unmute"))
    }

    @Test fun navigation() {
        assertEquals(Quick.Nav("back"), p("go back"))
        assertEquals(Quick.Nav("back"), p("back"))
        assertEquals(Quick.Nav("back"), p("wapas jao"))
        assertEquals(Quick.Nav("home"), p("home"))
        assertEquals(Quick.Nav("home"), p("go to the home screen"))
        assertEquals(Quick.Nav("scroll_down"), p("scroll down"))
        assertEquals(Quick.Nav("scroll_up"), p("scroll up"))
    }

    @Test fun playSomething() {
        assertEquals(Quick.Play("bhakti songs", ""), p("play bhakti songs"))
        assertEquals(Quick.Play("bhakti songs", ""), p("Hey Jarvis, play bhakti songs"))
        assertEquals(Quick.Play("bhakti songs", ""), p("bhakti songs chalao"))
        assertEquals(Quick.Play("arijit singh", "youtube"), p("play arijit singh on youtube"))
        assertEquals(Quick.Play("arijit singh", "ytmusic"), p("play arijit singh on youtube music"))
    }

    @Test fun openApps() {
        assertEquals(Quick.OpenApp("whatsapp"), p("open whatsapp"))
        assertEquals(Quick.OpenApp("youtube"), p("open YouTube"))
    }

    @Test fun openWhatsAppChats() {
        assertEquals(Quick.WaChat("mukta"), p("open Mukta's chat"))
        assertEquals(Quick.WaChat("mukta"), p("mukta ki chat kholo"))
        assertEquals(Quick.WaChat("papa"), p("open chat with papa"))
        assertEquals(Quick.WaChat("mukta"), p("open mukta", ScreenAgent.WA))   // in WhatsApp, a name is a chat
    }

    @Test fun sendWhatsAppMessages() {
        assertEquals(Quick.WaSend("mukta", "hello"), p("send hello to mukta"))
        assertEquals(Quick.WaSend("mukta", "hello"), p("send hello to mukta on whatsapp"))
        assertEquals(Quick.WaSend("mukta", "hello"), p("mukta ko hello bhejo"))
        assertEquals(Quick.WaSend("papa", "i am coming"), p("message papa saying i am coming"))
        assertEquals(Quick.WaSend("papa", "i am coming"), p("send a message to papa saying I am coming"))
        // In WhatsApp with a chat open: the message goes to that chat.
        assertEquals(Quick.WaSend(null, "i will be late"), p("send i will be late", ScreenAgent.WA))
        // Outside WhatsApp, "send …" without a name is not a message.
        assertEquals(null, (p("send i will be late") as? Quick.WaSend))
    }

    @Test fun typeAndSearch() {
        assertEquals(Quick.Type("good morning"), p("type good morning"))
        assertEquals(Quick.Search("cooking videos"), p("search cooking videos"))
        assertEquals(Quick.Play("cooking videos", "youtube_search"), p("search cooking videos on youtube"))
    }

    @Test fun questionsGoToTheModel() {
        assertNull(p("where is papa"))
        assertNull(p("what's the weather"))
        assertNull(p("what's the weather today?"))
        assertNull(p(""))
        assertNull(p("jarvis"))
    }

    /* Suspected parse bugs: clean() strips a trailing "do" / "karo" / "kar do", which the patterns below still expect. */

    @Test fun hinglishEndingInKaroOrDo() {
        assertEquals(Quick.Media("pause"), p("band karo"))                          // cleaned to "band"
        assertEquals(Quick.Media("play"), p("chalu karo"))                          // cleaned to "chalu"
        assertEquals(Quick.Media("volume_up"), p("awaaz badha do"))                 // cleaned to "awaaz badha"
        assertEquals(Quick.WaSend("mukta", "hello"), p("mukta ko hello bhej do"))  // cleaned to "... bhej"
        assertEquals(Quick.WaChat("mukta"), p("mukta ki chat khol do"))             // cleaned to "... khol"
        assertEquals(Quick.Search("cooking videos"), p("cooking videos search karo")) // cleaned to "... search"
        assertEquals(Quick.OpenApp("youtube"), p("youtube open karo"))              // cleaned to "youtube open"
    }

    /* Suspected parse bug: "search" is tried before "search for", so "for" ends up in the query. */
    @Test fun searchFor() {
        assertEquals(Quick.Search("cooking videos"), p("search for cooking videos"))
    }
}
