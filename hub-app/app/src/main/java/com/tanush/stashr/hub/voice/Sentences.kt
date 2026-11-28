package com.tanush.stashr.hub.voice

/**
 * Jarvis's answer arrives in pieces; each finished sentence is spoken while the rest is still being written (talk mode).
 * A sentence ends at . ! ? । followed by a space, not inside "4.2" or after "Rs."; a very long run is cut at a comma. Pure.
 */
class Sentences(private val maxLen: Int = 180, private val onSentence: (String) -> Unit) {
    private val buf = StringBuilder()
    private val end = Regex("""([.!?।]+)(\s+)(?=\S)""")
    private val shortForms = Regex("""\b(Rs|Mr|Mrs|Dr|vs|No|St)$""")

    fun push(piece: String) {
        buf.append(piece)
        while (true) {
            val s = buf.toString()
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

    private fun emit(s: String) { val t = s.replace(Regex("""\s+"""), " ").trim(); if (t.isNotEmpty()) onSentence(t) }
}
