package com.tanush.stashr.where.core

/**
 * Which notifications this phone shares with Jarvis ("What notifications do I have?"), and how they are cut down. Pure, so it is
 * unit-tested. Only the app's name, the title and a short text leave the phone; ongoing ones (music, navigation, downloads),
 * system ones, Stashr's own and private-on-the-lock-screen ones never do, and one-time codes are replaced by "a code".
 */
object NoticeLogic {
    private val SYSTEM = setOf("android", "com.android.systemui", "com.android.settings", "com.google.android.gms", "com.android.vending", "com.android.providers.downloads")
    private val BUSY_CATEGORIES = setOf("transport", "progress", "service", "sys", "navigation", "stopwatch", "call", "alarm")
    private val CODE = Regex("""\b(otp|code|pin|passcode|verification)([^0-9\n]{0,24})\b\d{4,8}\b""", RegexOption.IGNORE_CASE)
    private val CODE_FIRST = Regex("""\b\d{4,8}\b(?=[^.\n]{0,24}\b(otp|is your|verification|code)\b)""", RegexOption.IGNORE_CASE)
    private val LONG_NUMBER = Regex("""\b\d(?:[ -]?\d){11,18}\b""")
    private val SECRET = Regex("""\b(password|passcode|cvv)\b\s*[:=]""", RegexOption.IGNORE_CASE)

    /** True when this notification may be shared. `ownPackage`: Stashr Location itself. */
    fun shareable(pkg: String, ownPackage: String, ongoing: Boolean, groupSummary: Boolean, category: String?, secret: Boolean, title: String, text: String): Boolean {
        if (pkg == ownPackage || pkg in SYSTEM || pkg.startsWith("com.tanush.stashr")) return false
        if (ongoing || groupSummary || secret) return false
        if (category != null && category in BUSY_CATEGORIES) return false
        if (title.isBlank() && text.isBlank()) return false
        if (SECRET.containsMatchIn("$title $text")) return false
        return true
    }

    /** Codes and card numbers out, one line, at most `max` characters. */
    fun clean(s: String, max: Int): String {
        var t = s.replace(Regex("""[\u0000-\u001f]+"""), " ").replace(Regex("""\s+"""), " ").trim()
        t = CODE.replace(t) { m -> "${m.groupValues[1]}${m.groupValues[2]}a code" }
        t = CODE_FIRST.replace(t, "a code")
        t = LONG_NUMBER.replace(t, "a long number")
        return if (t.length > max) t.substring(0, max - 1).trimEnd() + "…" else t
    }
}
