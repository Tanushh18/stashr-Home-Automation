package com.tanush.stashr.hub.voice

/**
 * What the microphone heard, while talking to Jarvis: the words that steer it (pause, stop, continue), which of the recogniser's
 * guesses to trust, and which errors mean "no network". Pure, so it is unit-tested (SentencesTest style).
 *
 * While Jarvis is speaking only a control word, the wake word or a sentence that starts by interrupting counts ("ruko", "stop",
 * "Jarvis, …", "wait, no, tell me the second point"): the TV, people talking in the room and Jarvis's own voice coming back no
 * longer cut it off or become a question.
 */
object TalkWords {
    private val opt = setOf(RegexOption.IGNORE_CASE)
    private val PAUSE = Regex("""^\s*(?:jarvis\s+)?(pause|wait|hold on|hold|one (?:minute|second|sec)|ek (?:minute|min|second|sec|second ruko)|ruko|ruk|ruk jao|thehro|thahro|zara ruko|ek minute ruko)(?:\s+jarvis)?\s*[.!]?\s*$""", opt)
    private val STOP = Regex("""^\s*(?:jarvis\s+)?(stop|stop it|stop talking|bas|bas karo|bas bas|chup|chup raho|shut up|quiet|be quiet|enough|cancel|band karo|rehne do|chhodo)(?:\s+jarvis)?\s*[.!]?\s*$""", opt)
    private val RESUME = Regex("""^\s*(?:ok(?:ay)?\s+|haan\s+)?(continue|go on|resume|carry on|keep going|aage|aage bolo|haan bolo|bolo|go ahead|phir se|chalo|continue please)(?:\s+jarvis)?\s*[.!]?\s*$""", opt)

    /** "pause", "stop", "resume" or "". */
    fun control(heard: String): String {
        val t = heard.trim()
        return when {
            t.isEmpty() -> ""
            PAUSE.matches(t) -> "pause"
            STOP.matches(t) -> "stop"
            RESUME.matches(t) -> "resume"
            else -> ""
        }
    }

    /**
     * The recogniser's first guess, or null when it should not count: in a follow-up listen (after an answer, no wake word) a guess
     * Android scored low is someone else talking or the TV, not a question. Android gives -1 or 0 when it has no score.
     */
    fun accept(results: List<String>, scores: FloatArray?, followUp: Boolean): String? {
        val first = results.firstOrNull()?.trim().orEmpty()
        if (first.isEmpty()) return null
        val c = scores?.firstOrNull() ?: -1f
        if (followUp && c > 0f && c < LOW_CONFIDENCE && control(first).isEmpty()) return null
        return first
    }

    /** The other guesses, for the server to try its rules on (at most 3, without the first and without repeats). */
    fun alternatives(results: List<String>): List<String> =
        results.drop(1).map { it.trim() }.filter { it.isNotEmpty() && !it.equals(results.firstOrNull()?.trim(), ignoreCase = true) }.distinct().take(3)

    /** SpeechRecognizer.ERROR_NETWORK_TIMEOUT (1), ERROR_NETWORK (2), ERROR_SERVER (4): the online recogniser cannot be reached. */
    fun isNetworkError(error: Int) = error == 1 || error == 2 || error == 4

    /** The microphone line on the Jarvis screen. */
    fun micLine(listening: Boolean, wakeOn: Boolean): String = when {
        listening -> "● MIC ON"
        wakeOn -> "○ WAKE WORD ONLY"
        else -> "MIC OFF"
    }


    // "Hey Jarvis" and the ways a recognizer tends to mishear it. "Hey Travis" and a bare "stash" are not here: they are other
    // words (the TV says them), not Jarvis's name.
    private val WAKE = listOf("hey jarvis", "hi jarvis", "ok jarvis", "okay jarvis", "hello jarvis", "hey jervis", "hey javis", "hey jarvish", "hey jarvas",
        "hey jarves", "a jarvis", "jarvis", "jervis", "jarvish", "हे जार्विस", "जार्विस", "hey stashr", "hey stasher", "hi stashr", "hi stasher", "stashr", "stasher",
        "हे स्टैशर", "स्टैशर", "स्टेशर", "स्टाशर")

    private fun boundary(s: String, i: Int) = i < 0 || i >= s.length || !s[i].isLetterOrDigit()

    /**
     * The words after the wake word, "" for the wake word alone, or null when the sentence has no wake word. The name must be a
     * word of its own ("jarvisx" is not it) and among the first three words ("tell papa that jarvis is ready" is not for Jarvis).
     */
    fun afterWake(sentence: String): String? {
        val s = sentence.lowercase(java.util.Locale.ROOT).trim()
        for (w in WAKE) {
            var i = s.indexOf(w)
            while (i >= 0) {
                val end = i + w.length
                if (boundary(s, i - 1) && boundary(s, end)) {
                    val before = s.substring(0, i).split(Regex("""[^\p{L}\p{N}']+""")).count { it.isNotEmpty() }
                    if (before > 2) return null
                    return s.substring(end).trim().trimStart(',', '.', '!', '?', ' ', '-').trim()
                }
                i = s.indexOf(w, i + 1)
            }
        }
        return null
    }

    /** What was said over Jarvis while it spoke: kind "ask" (a new question: `rest`), "pause", "stop", or "" (not for Jarvis). */
    data class Barge(val kind: String, val rest: String = "")

    // Words that start talking over someone: "wait", "no", "actually", "ruko", "suno", "Jarvis"… (a filler like "okay" may come first).
    private val LEAD = Regex("""^(?:(?:ok|okay|arre|arey|haan|hmm|um|uh)[\s,.!]+)?(hey jarvis|jarvis|wait|hold on|one sec(?:ond)?|one minute|no|nope|nahi|nahin|na|actually|sorry|excuse me|listen|ruko|ruk jao|ruk|suno|sunno|ek minute|ek second|accha|acha|achha|matlab)\b[\s,.!?…-]*""", opt)
    private val STOPWORD = Regex("""\b(stop|bas)\b""", opt)

    /**
     * Talking over Jarvis. A control word alone ("ruko", "bas") pauses or stops it. A sentence that starts by interrupting ("wait,
     * no, tell me the second point", "Jarvis, what about tomorrow", "nahi nahi, weather batao") stops it and asks the rest, when the
     * rest has at least MIN_BARGE_WORDS words; the interrupting words alone ("wait, no") pause it to listen. Anything else (the TV,
     * the room) is not for Jarvis. Whether it was the owner and not Jarvis's own voice is checked by the caller (isOwner).
     */
    fun barge(heard: String): Barge {
        val t = heard.trim()
        if (t.isEmpty()) return Barge("")
        when (control(t)) { "pause" -> return Barge("pause"); "stop" -> return Barge("stop") }
        var rest = t
        var leads = 0
        while (leads < 5) {
            val m = LEAD.find(rest) ?: break
            if (m.value.isBlank()) break
            rest = rest.substring(m.range.last + 1)
            leads++
        }
        if (leads == 0) return Barge("")
        rest = rest.trim().trimStart(',', '.', '!', '?', '-', ' ').trim()
        if (words(rest) >= MIN_BARGE_WORDS) return Barge("ask", rest)
        return if (STOPWORD.containsMatchIn(rest)) Barge("stop") else Barge("pause")
    }

    /** A partial result that already looks like talking over Jarvis: it stops speaking at once, and the full sentence decides. */
    fun startsBarge(partial: String): Boolean {
        val t = partial.trim()
        return t.isNotEmpty() && (control(t) == "pause" || control(t) == "stop" || LEAD.find(t)?.value?.isNotBlank() == true)
    }

    private fun words(s: String) = s.split(Regex("""\s+""")).count { w -> w.any { it.isLetterOrDigit() } }

    const val MIN_BARGE_WORDS = 2

    const val LOW_CONFIDENCE = 0.45f
}
