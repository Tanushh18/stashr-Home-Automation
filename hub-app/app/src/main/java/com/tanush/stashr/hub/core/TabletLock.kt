package com.tanush.stashr.hub.core

import kotlinx.coroutines.delay

/**
 * The tablet has one screen, and three things drive it through Accessibility: the WhatsApp lead sender, the WhatsApp group sender
 * (reminders, "reached office"...) and the LinkedIn runner. WhatsApp always comes first: when a WhatsApp message wants the screen while
 * LinkedIn is filling a form, LinkedIn closes its form at the next step (nothing half-sent; the application is not submitted) and gives
 * the screen back, and Stashr puts that job back in line. LinkedIn never starts while a WhatsApp message is being sent.
 */
object TabletLock {
    @Volatile var linkedInActive = false
        private set
    @Volatile private var whatsappWaiting = 0

    /** True when WhatsApp is waiting for the screen: the LinkedIn runner must stop at its next step. */
    fun whatsappWants(): Boolean = whatsappWaiting > 0

    /** Called by the WhatsApp senders before they open WhatsApp: waits (at most 2 minutes) for LinkedIn to give the screen back. */
    suspend fun <T> forWhatsApp(block: suspend () -> T): T {
        synchronized(this) { whatsappWaiting++ }
        try {
            val until = System.currentTimeMillis() + 120_000
            while (linkedInActive && System.currentTimeMillis() < until) delay(300)
            return block()
        } finally { synchronized(this) { whatsappWaiting-- } }
    }

    /** Takes the screen for LinkedIn; false when WhatsApp has it or wants it. */
    @Synchronized fun tryLinkedIn(whatsappBusy: Boolean): Boolean {
        if (linkedInActive || whatsappWaiting > 0 || whatsappBusy) return false
        linkedInActive = true
        return true
    }
    @Synchronized fun releaseLinkedIn() { linkedInActive = false }
}
