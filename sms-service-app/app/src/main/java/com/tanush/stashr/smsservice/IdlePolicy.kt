package com.tanush.stashr.smsservice

/**
 * When the service sleeps and when it checks again. Plain numbers and rules, no Android, so they are tested on a computer.
 *
 * Awake = the foreground service runs and holds the server connection open (a "long poll": one request every ~25 seconds,
 * answered the moment a message arrives). Asleep = no service, no notification, no wake lock: only one alarm a minute that makes
 * a single short request and wakes the service up if there is something to send.
 */
object IdlePolicy {
    /** No work for this long: the service stops itself (the queue is empty, or the sending window is over). */
    const val IDLE_STOP_MS = 90_000L

    /** While asleep, the phone asks the servers this often whether anything is waiting. An OTP waits at most this long. */
    const val IDLE_CHECK_MS = 60_000L

    /** How long a request to the server is held open waiting for a message. */
    const val LONG_POLL_SEC = 25

    fun shouldStop(now: Long, lastWorkAt: Long, busy: Boolean): Boolean = !busy && now - lastWorkAt >= IDLE_STOP_MS

    /**
     * When to check next while asleep. Normally in a minute; sooner when the server says a sending window opens before that
     * (`wakeInSec`), plus two seconds so the check lands just inside the window.
     */
    fun nextCheckMs(wakeInSec: Long?): Long =
        if (wakeInSec != null && wakeInSec > 0 && wakeInSec * 1000L < IDLE_CHECK_MS) wakeInSec * 1000L + 2_000L else IDLE_CHECK_MS
}
