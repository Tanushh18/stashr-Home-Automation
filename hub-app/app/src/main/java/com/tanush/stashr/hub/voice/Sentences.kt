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
        // Times, money and maths the way a person says them (same rules as the server's speakable()).
        t = Regex("""\b0?(\d{1,2}):00\s?([AaPp])\.?[Mm]\.?""").replace(t) { m -> "${m.groupValues[1]} ${m.groupValues[2].uppercase()}M" }
        t = t.replace(Regex("""\b0(\d):(\d{2})\b"""), "$1:$2")
        t = t.replace(Regex("""(?:₹|\bRs\.?|\bINR)\s?(\d{1,3}(?:,\d{2,3})*(?:\.\d+)?|\d+(?:\.\d+)?)"""), "$1 rupees").replace(Regex("""₹\s?"""), "rupees ")
        t = t.replace(Regex("""(\d)\s*[x×*]\s*(\d)"""), "$1 times $2").replace(Regex("""\s\+\s|(?<=\w)\+(?=\w)"""), " plus ").replace(Regex("""\s=\s"""), " equals ")
        t = Regex("""\b(\d{1,2})/(\d{1,2})/(\d{4})\b""").replace(t) { m -> "${m.groupValues[1].toInt()} ${months.getOrElse(m.groupValues[2].toInt() - 1) { m.groupValues[2] }} ${m.groupValues[3]}" }
        t = t.replace(Regex("""(?<![\d/])(\d{1,4})/(\d{1,4})(?![\d/])"""), "$1 of $2")
        t = t.replace(Regex("""(\d)\s?ms\b"""), "$1 milliseconds").replace(Regex("""(\d)\s?km\b"""), "$1 kilometres").replace(Regex("""(\d)\s?°\s?C\b"""), "$1 degrees").replace("°", " degrees")
        t = t.replace(Regex("""(?i)\be\.g\."""), "for example").replace(Regex("""(?i)\bi\.e\."""), "that is").replace(Regex("""(?i)\betc\."""), "and so on")
        t = t.replace(Regex("""\s*[—–]\s*"""), ", ")
        t = t.replace("%", " percent").replace("&", " and ")
        t = t.replace(Regex("""\s*(->|→|=>)\s*"""), " to ")
        t = t.replace(Regex("""(?m)^\s*(#+|[-*•]|\d+[.)])\s+"""), "")
        t = t.replace(Regex("""[_“”"*#`|~<>\[\]{}\\^]"""), " ")
        t = t.replace(Regex("""\s+([,.!?])"""), "$1").replace(Regex("""\s+"""), " ").trim()
        return if (t.length > 600) t.substring(0, 600) else t
    }
}
