package com.tanush.stashr.hub

import com.tanush.stashr.hub.voice.Sentences
import org.junit.Assert.assertEquals
import org.junit.Test

class SentencesTest {
    private fun run(vararg pieces: String): List<String> {
        val out = ArrayList<String>()
        val s = Sentences { out.add(it) }
        pieces.forEach { s.push(it) }
        s.flush()
        return out
    }

    @Test fun sentencesInPieces() = assertEquals(listOf("Papa ghar par hain.", "Unki battery 77% hai!", "Aur kuch?"), run("Papa ghar ", "par hain. Unki batt", "ery 77% hai! Aur kuch?"))
    @Test fun numbersAndShortForms() = assertEquals(listOf("Papa is 4.2 km away.", "Rs. 500 is due today."), run("Papa is 4.2 km away. Rs. 500 is due today."))
    @Test fun longRunIsCutAtAComma() {
        val long = "Today you have a meeting at ten with the design team, then lunch with Mukta at one, then the bank visit at four in Gurgaon, and in the evening the cricket match on TV, and finally dinner"
        val out = run(long)
        assert(out.size >= 2)
        assertEquals(long, out.joinToString(" "))
    }
}
