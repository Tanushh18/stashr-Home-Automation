package com.tanush.stashr.hub.voice

/**
 * Jarvis's answer arrives in pieces; each finished sentence is spoken while the rest is still being written (talk mode).
 * A sentence ends at . ! ? । followed by a space, not inside "4.2" or after "Rs."; a very long run is cut at a comma. Pure.
 */
class Sentences(private val maxLen: Int = 180, private val onSentence: (String) -> Unit) {
    private val buf = StringBuilder()
    private val end = Regex("""([.!?।]+)(\s+)(?=\S)""")
    private val shortForms = Regex("""\b(Rs|Mr|Mrs|Dr|vs|No|St)$""")

    private var first = true

    fun push(piece: String) {
        buf.append(piece)
        while (true) {
            val s = buf.toString()
            // The very first piece is spoken as soon as it makes sense (at a comma after a few words), so Jarvis starts talking
            // while the rest of the sentence is still being written.
            if (first) {
                val c = s.indexOf(", ", 25)
                if (c in 25..120) { emit(s.substring(0, c + 1)); buf.delete(0, c + 2); continue }
            }
            var cut = -1
            var skip = 0
            for (m in end.findAll(s)) {
                val before = s.substring(0, m.range.first)
                val after = s.substring(m.range.last + 1)
                if (shortForms.containsMatchIn(before)) continue
                if (before.lastOrNull()?.isDigit() == true && after.firstOrNull()?.isDigit() == true) continue
                cut = m.range.first + m.groupValues[1].length
                skip = m.groupValues[2].length
                break
            }
            if (cut > 0) { emit(s.substring(0, cut)); buf.delete(0, cut + skip); continue }
            if (s.length > maxLen) {
                val c = s.lastIndexOf(", ", maxLen)
                if (c > 40) { emit(s.substring(0, c + 1)); buf.delete(0, c + 2); continue }
            }
            break
        }
    }

    fun flush() { emit(buf.toString()); buf.clear() }

    private fun emit(s: String) { val t = s.replace(Regex("""\s+"""), " ").trim(); if (t.isNotEmpty()) { first = false; onSentence(t) } }
}

/**
 * Text made fit to be read aloud by the tablet's own voice (the server cleans its own the same way, utils/jarvisTts.js speakable):
 * no markdown, #, _, `, |, links or brackets; ISO dates as "29 November 2026", times without seconds; ₹ and % as words. Pure.
 */
object SpeechText {
    private val months = listOf("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")
    fun clean(text: String): String {
        var t = text
        t = t.replace(Regex("""[\x{1F300}-\x{1FAFF}\x{2600}-\x{27BF}\x{FE0F}\x{200D}]"""), "")
        t = t.replace(Regex("""https?://\S+|\bwww\.\S+"""), "a link")
        t = Regex("""\b(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?Z?)?""").replace(t) { m ->
            val (y, mo, d, h, mi) = m.destructured
            "${d.toInt()} ${months.getOrElse(mo.toInt() - 1) { mo }} $y" + (if (h.isNotEmpty()) " at $h:$mi" else "")
        }
        t = t.replace(Regex("""\b(\d{1,2}):(\d{2}):\d{2}(?:\.\d+)?Z?\b"""), "$1:$2")
        t = t.replace(Regex("""₹\s?"""), "rupees ").replace("%", " percent").replace("&", " and ")
        t = t.replace(Regex("""\s*(->|→|=>)\s*"""), " to ")
        t = t.replace(Regex("""(?m)^\s*(#+|[-*•]|\d+[.)])\s+"""), "")
        t = t.replace(Regex("""[_“”"*#`|~<>\[\]{}\\^]"""), " ")
        t = t.replace(Regex("""\s+([,.!?])"""), "$1").replace(Regex("""\s+"""), " ").trim()
        return if (t.length > 600) t.substring(0, 600) else t
    }
}
