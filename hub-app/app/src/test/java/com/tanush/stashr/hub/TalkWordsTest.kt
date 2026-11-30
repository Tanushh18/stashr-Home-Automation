package com.tanush.stashr.hub

import com.tanush.stashr.hub.voice.TalkWords
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TalkWordsTest {
    @Test fun controlWords() {
        assertEquals("pause", TalkWords.control("ruko"))
        assertEquals("pause", TalkWords.control("Jarvis wait"))
        assertEquals("pause", TalkWords.control("ek minute"))
        assertEquals("stop", TalkWords.control("bas karo"))
        assertEquals("stop", TalkWords.control("stop talking"))
        assertEquals("resume", TalkWords.control("continue"))
        assertEquals("resume", TalkWords.control("haan bolo"))
        // A sentence with a control word inside is a question, not a control.
        assertEquals("", TalkWords.control("stop the music on the tv"))
        assertEquals("", TalkWords.control("what is the weather"))
        assertEquals("", TalkWords.control(""))
    }

    @Test fun followUpsIgnoreLowConfidenceTalk() {
        val tv = listOf("and now the news from delhi")
        assertNull(TalkWords.accept(tv, floatArrayOf(0.2f), followUp = true))
        assertEquals("and now the news from delhi", TalkWords.accept(tv, floatArrayOf(0.2f), followUp = false))
        assertEquals("papa kahan hai", TalkWords.accept(listOf("papa kahan hai"), floatArrayOf(0.9f), followUp = true))
        // No score from Android (-1 / 0 / missing): trusted.
        assertEquals("papa kahan hai", TalkWords.accept(listOf("papa kahan hai"), floatArrayOf(-1f), followUp = true))
        assertEquals("papa kahan hai", TalkWords.accept(listOf("papa kahan hai"), null, followUp = true))
        // A control word always counts.
        assertEquals("stop", TalkWords.accept(listOf("stop"), floatArrayOf(0.1f), followUp = true))
        assertNull(TalkWords.accept(emptyList(), null, followUp = false))
    }

    @Test fun alternativesAndErrors() {
        assertEquals(listOf("papa kahan hai", "papa kaha hai"), TalkWords.alternatives(listOf("pa pa ka hai", "papa kahan hai", "Pa pa ka hai", "papa kaha hai", "papa kahan hain", "x")).take(2))
        assertEquals(3, TalkWords.alternatives(listOf("a", "b", "c", "d", "e")).size)
        assertEquals(true, TalkWords.isNetworkError(2))
        assertEquals(false, TalkWords.isNetworkError(7))
        assertEquals("● MIC ON", TalkWords.micLine(listening = true, wakeOn = true))
        assertEquals("○ WAKE WORD ONLY", TalkWords.micLine(listening = false, wakeOn = true))
        assertEquals("MIC OFF", TalkWords.micLine(listening = false, wakeOn = false))
    }
}
