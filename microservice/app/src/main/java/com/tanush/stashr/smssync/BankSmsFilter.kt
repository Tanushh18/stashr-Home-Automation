package com.tanush.stashr.smssync

/** Matches Federal Bank sender/body aliases while avoiding OTP content. */
object BankSmsFilter {
    const val DEFAULT_MATCH = "fed"
    private val pattern = Regex("fed|fdrl", RegexOption.IGNORE_CASE)
    private val otpPattern = Regex("\\b(?:otp|one[- ]time password)\\b", RegexOption.IGNORE_CASE)

    fun matches(address: String?, body: String?): Boolean {
        // OTPs are not transaction records; do not upload them even when the bank name is present.
        if (!body.isNullOrBlank() && otpPattern.containsMatchIn(body)) return false
        return (!address.isNullOrBlank() && pattern.containsMatchIn(address)) ||
            (!body.isNullOrBlank() && pattern.containsMatchIn(body))
    }
}
