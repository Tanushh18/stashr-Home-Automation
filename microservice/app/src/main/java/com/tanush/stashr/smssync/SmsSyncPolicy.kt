package com.tanush.stashr.smssync

import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

/** Pure sync rules; kept separate from Android APIs so they can be unit-tested on CI. */
object SmsSyncPolicy {
    const val OVERLAP_MS = 5 * 60 * 1000L
    const val MAX_INBOX_ROWS = 2000
    const val SERVER_BATCH_SIZE = 200

    fun startOfDayIst(yyyyMmDd: String): Long {
        try {
            val parser = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply {
                isLenient = false
                timeZone = TimeZone.getTimeZone("Asia/Kolkata")
            }
            val parsed = parser.parse(yyyyMmDd)
                ?: throw IllegalArgumentException("Invalid Stashr Money start date.")
            // Reject trailing characters too; SimpleDateFormat.parse(String) otherwise accepts valid prefixes.
            if (parser.format(parsed) != yyyyMmDd) {
                throw IllegalArgumentException("Invalid Stashr Money start date.")
            }
            return parsed.time
        } catch (e: IllegalArgumentException) {
            throw e
        } catch (e: Exception) {
            throw IllegalArgumentException("Invalid Stashr Money start date.", e)
        }
    }

    fun sinceMillis(startDate: String, localCursor: Long): Long {
        val start = startOfDayIst(startDate)
        return if (localCursor > 0) maxOf(start, localCursor - OVERLAP_MS) else start
    }

    fun advanceCursor(current: Long, batchLastDate: Long, serverLastSmsAt: Long): Long =
        maxOf(current, batchLastDate, serverLastSmsAt)

    fun <T> batches(items: List<T>, batchSize: Int = SERVER_BATCH_SIZE): List<List<T>> {
        require(batchSize in 1..SERVER_BATCH_SIZE) { "Batch size must be between 1 and 200." }
        return items.chunked(batchSize)
    }
}
