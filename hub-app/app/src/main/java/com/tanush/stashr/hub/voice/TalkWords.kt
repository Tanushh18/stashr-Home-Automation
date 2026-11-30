package com.tanush.stashr.hub.voice

/**
 * What the microphone heard, while talking to Jarvis: the words that steer it (pause, stop, continue), which of the recogniser's
 * guesses to trust, and which errors mean "no network". Pure, so it is unit-tested (SentencesTest style).
 *
 * While Jarvis is speaking only a control word or the wake word counts ("ruko", "stop", "Jarvis, …"): the TV, people talking in
 * the room and Jarvis's own voice coming back no longer cut it off or become a question.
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

    const val LOW_CONFIDENCE = 0.45f
}
