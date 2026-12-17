package com.tanush.stashr.hub.core

import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * The tablet has one screen, and three things drive it through Accessibility: the WhatsApp lead sender, the WhatsApp group sender
 * (reminders, "reached office"...) and the LinkedIn runner. WhatsApp always comes first: when a WhatsApp message wants the screen while
 * a job run is only looking around, it gives the screen back at its next step and Stashr puts that job back in line. Once a form's
 * questions have gone to the models, the form is finished and submitted first and the WhatsApp message goes right after it.
 * A job run never starts while a WhatsApp message is being sent or is waiting.
 */
object TabletLock {
    @Volatile var linkedInActive = false
        private set
    @Volatile private var whatsappWaiting = 0

    /** True when WhatsApp is waiting for the screen: the LinkedIn runner must stop at its next step. */
    fun whatsappWants(): Boolean = whatsappWaiting > 0

    @Volatile private var formHeld = false
    private val whatsapp = Mutex()                 // one WhatsApp message at a time, in the order they came

    /** True when the job run must give the screen back now. */
    fun mustYield(): Boolean = whatsappWaiting > 0 && !formHeld
    /** A form is being answered: it is submitted before the screen is given up. */
    fun holdForm() { if (linkedInActive) formHeld = true }
    fun formDone() { formHeld = false }

    /** Called by the WhatsApp senders before they open WhatsApp: waits (at most 2 minutes) for LinkedIn to give the screen back. */
    suspend fun <T> forWhatsApp(block: suspend () -> T): T {
        synchronized(this) { whatsappWaiting++ }
        try {
            val from = System.currentTimeMillis()
            while (linkedInActive && System.currentTimeMillis() - from < (if (formHeld) 1_200_000L else 120_000L)) delay(300)
            return whatsapp.withLock { block() }
        } finally { synchronized(this) { whatsappWaiting-- } }
    }

    /** Takes the screen for LinkedIn; false when WhatsApp has it or wants it. */
    @Synchronized fun tryLinkedIn(whatsappBusy: Boolean): Boolean {
        if (linkedInActive || whatsappWaiting > 0 || whatsappBusy) return false
        linkedInActive = true
        ScreenKeeper.on(com.tanush.stashr.hub.whatsapp.WhatsAppAccessibility.instance)
        return true
    }
    @Synchronized fun releaseLinkedIn() { linkedInActive = false; formHeld = false; ScreenKeeper.off(com.tanush.stashr.hub.whatsapp.WhatsAppAccessibility.instance) }
}
