package com.tanush.stashr.smssync

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.Telephony

internal data class BankSms(
    val address: String,
    val body: String,
    val date: Long
)

object SmsInboxReader {
    fun hasPermissions(context: Context): Boolean =
        context.checkSelfPermission(Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED &&
            context.checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED

    /** Reads only inbox entries after the chosen date and matching the Federal Bank sender filter. */
    internal fun readSince(context: Context, sinceMs: Long): List<BankSms> {
        if (context.checkSelfPermission(Manifest.permission.READ_SMS) != PackageManager.PERMISSION_GRANTED) {
            throw SecurityException("Allow Stashr SMS Sync to read SMS before syncing.")
        }
        val result = ArrayList<BankSms>()
        val cursor = context.contentResolver.query(
            Telephony.Sms.Inbox.CONTENT_URI,
            arrayOf(Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE),
            "${Telephony.Sms.DATE} >= ?",
            arrayOf(sinceMs.toString()),
            "${Telephony.Sms.DATE} ASC"
        ) ?: return result

        cursor.use { rows ->
            val addressColumn = rows.getColumnIndex(Telephony.Sms.ADDRESS)
            val bodyColumn = rows.getColumnIndex(Telephony.Sms.BODY)
            val dateColumn = rows.getColumnIndex(Telephony.Sms.DATE)
            while (rows.moveToNext() && result.size < SmsSyncPolicy.MAX_INBOX_ROWS) {
                val date = if (dateColumn >= 0 && !rows.isNull(dateColumn)) rows.getLong(dateColumn) else 0L
                if (date < sinceMs) continue
                val address = if (addressColumn >= 0 && !rows.isNull(addressColumn)) rows.getString(addressColumn) else ""
                val body = if (bodyColumn >= 0 && !rows.isNull(bodyColumn)) rows.getString(bodyColumn) else ""
                if (body.isNullOrBlank() || !BankSmsFilter.matches(address, body)) continue
                result.add(BankSms(address.orEmpty().take(120), body.take(600), date))
            }
        }
        return result
    }
}
