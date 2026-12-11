package com.tanush.stashr.smssync

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony

/** Wakes the sync worker for a matching bank SMS; message contents are never stored or sent from this receiver. */
class SmsArrivalReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        if (!AppPreferences.store(context).getBoolean(AppPreferences.ENABLED, false)) return
        try {
            val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
            val matching = messages.any { BankSmsFilter.matches(it.originatingAddress, it.messageBody) }
            if (matching) SyncWorker.enqueueNow(context)
        } catch (_: Exception) {
            // The periodic worker remains the fallback if a device/vendor sends an unexpected broadcast shape.
        }
    }
}
