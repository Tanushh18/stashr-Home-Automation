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

    @Test fun wakeWordIsTakenOffOnlyWhenItIsJarvissName() {
        assertEquals("turn off the lights", TalkWords.afterWake("Hey Jarvis, turn off the lights"))
        assertEquals("what about tomorrow", TalkWords.afterWake("okay so jarvis what about tomorrow"))
        assertEquals("", TalkWords.afterWake("Jarvis"))
        assertEquals("tv ki awaaz kam karo", TalkWords.afterWake("hey stashr tv ki awaaz kam karo"))
        // Not Jarvis's name: other words, or the name deep inside someone else's sentence.
        assertNull(TalkWords.afterWake("hey travis scott is on tour"))
        assertNull(TalkWords.afterWake("i stashed it in the drawer"))
        assertNull(TalkWords.afterWake("jarvisx is a robot"))
        assertNull(TalkWords.afterWake("tell papa that the new jarvis update is ready"))
        assertNull(TalkWords.afterWake("what is the weather"))
    }

    @Test fun talkingOverJarvis() {
        // "Wait, no. Tell me the second point.": Jarvis stops and answers the rest.
        assertEquals(TalkWords.Barge("ask", "Tell me the second point."), TalkWords.barge("Wait, no. Tell me the second point."))
        assertEquals(TalkWords.Barge("ask", "weather batao"), TalkWords.barge("nahi nahi, weather batao"))
        assertEquals(TalkWords.Barge("ask", "what about tomorrow"), TalkWords.barge("Jarvis, what about tomorrow"))
        assertEquals(TalkWords.Barge("ask", "doosra point batao"), TalkWords.barge("ruko, doosra point batao"))
        assertEquals(TalkWords.Barge("ask", "that's not what I asked"), TalkWords.barge("actually that's not what I asked"))
        // The interrupting words alone pause it to listen; control words do what they always did.
        assertEquals(TalkWords.Barge("pause"), TalkWords.barge("wait, no"))
        assertEquals(TalkWords.Barge("pause"), TalkWords.barge("ruko"))
        assertEquals(TalkWords.Barge("stop"), TalkWords.barge("bas karo"))
        assertEquals(TalkWords.Barge("stop"), TalkWords.barge("Jarvis stop"))
        // The TV and the room: a sentence that does not start by interrupting is not for Jarvis.
        assertEquals(TalkWords.Barge(""), TalkWords.barge("and now the news from delhi"))
        assertEquals(TalkWords.Barge(""), TalkWords.barge("stop the music on the tv"))
        assertEquals(TalkWords.Barge(""), TalkWords.barge("nobody knows the answer"))
        assertEquals(TalkWords.Barge(""), TalkWords.barge("naukri pe naya job aaya"))
        assertEquals(TalkWords.Barge(""), TalkWords.barge(""))
    }

    @Test fun partialsThatStartATalkOver() {
        assertEquals(true, TalkWords.startsBarge("wait"))
        assertEquals(true, TalkWords.startsBarge("no tell me"))
        assertEquals(true, TalkWords.startsBarge("Jarvis"))
        assertEquals(true, TalkWords.startsBarge("bas"))
        assertEquals(false, TalkWords.startsBarge("the weather in delhi"))
        assertEquals(false, TalkWords.startsBarge("nobody"))
        assertEquals(false, TalkWords.startsBarge(""))
    }
}
