package com.tanush.stashr.where.work

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.tanush.stashr.where.core.Prefs

/**
 * The Stashr server's only messages: { type: "locate" | "now" | "lock" | "ring" | "call" | "open_url" }. It carries no location and no personal data; it just wakes this app
 * so it reports where the phone is (the same report as a timed check). "now" is the Refresh location button on the website.
 */
class FcmService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        if (!Prefs(applicationContext).linked) return
        val type = message.data["type"] ?: return
        if (type == "locate" || type == "now") {
            // Server wake-ups also check whether Android's device-wide Location switch was disabled.
            LocationRecovery.check(applicationContext)
            Scheduler.pushed(applicationContext, force = type == "now")
        }
        // "lock": the Lock button in Stashr. RemoteLock checks that it is switched on, linked and fresh (see core/LockLogic.kt).
        if (type == "lock") RemoteLock.handle(applicationContext, message.sentTime)
        // "ring": Jarvis in Stashr was asked to find this phone (only for phones the owner ticked for Jarvis). Old pushes are ignored.
        if (type == "ring" && System.currentTimeMillis() - message.sentTime < 5 * 60_000L) Ringer.ring(applicationContext)
        // "call" / "open_url": Jarvis asked this phone to call someone or open an https link (the owner said yes first). Each is a
        // notification whose tap opens the dialer or the link (see PhoneActions.kt); nothing is dialled or opened by itself.
        if (type == "call") PhoneActions.call(applicationContext, message.data["number"], message.data["name"], message.sentTime)
        if (type == "open_url") PhoneActions.openUrl(applicationContext, message.data["url"], message.sentTime)
    }

    /** Firebase gave this phone a new push address: keep it and let Stashr know soon (it travels with the next report). */
    override fun onNewToken(token: String) {
        val prefs = Prefs(applicationContext)
        prefs.fcmToken = token
        if (prefs.linked) Scheduler.next(applicationContext, 10)
    }
}
