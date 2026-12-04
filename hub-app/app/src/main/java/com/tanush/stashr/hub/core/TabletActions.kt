package com.tanush.stashr.hub.core

import android.content.Context
import android.media.AudioManager
import android.os.SystemClock
import android.view.KeyEvent

/**
 * Things the tablet does to itself at once, without a queue round trip: "pause music on my tablet", "tablet ki awaaz kam karo".
 * Used when Jarvis answers a question asked on the tablet (the answer carries `local`), and by the "media" command from Stashr.
 * The music app (YouTube Music) gets the same media keys a Bluetooth remote would send.
 */
object TabletActions {
    val MEDIA = setOf("pause", "play", "play_pause", "next", "previous", "volume_up", "volume_down", "mute", "unmute")

    /** Runs one action; returns what happened, or throws for an action this version does not know. */
    fun run(ctx: Context, type: String, action: String): String {
        return when (type) {
            "media" -> media(ctx, action)
            "app" -> AppLauncher.open(ctx, action)          // "open YouTube": action is the app's spoken name
            "pin" -> pin(ctx, action)
            else -> throw IllegalArgumentException("This app version does not know “$type”")
        }
    }

    /** "PIN off / on / auto / lock" said on the tablet: only while it is open (a stranger can't switch off a locked tablet). */
    fun pin(ctx: Context, action: String): String {
        if (!PinGate.hasPin(ctx)) throw IllegalStateException("No PIN is set yet: tap Set PIN on the Jarvis screen")
        if (action != "lock" && action != "on" && PinGate.locked(ctx)) throw IllegalStateException("Unlock the tablet first")
        return when (action) {
            "lock" -> { if (PinGate.mode(ctx) == PinGate.MODE_OFF) PinGate.setMode(ctx, PinGate.MODE_ON); PinGate.lock(); "Locked" }
            "on", "off", "auto" -> { PinGate.setMode(ctx, action); "PIN $action" }
            else -> throw IllegalArgumentException("Unknown PIN action")
        }
    }

    fun media(ctx: Context, action: String): String {
        val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        fun key(code: Int) {
            val t = SystemClock.uptimeMillis()
            am.dispatchMediaKeyEvent(KeyEvent(t, t, KeyEvent.ACTION_DOWN, code, 0))
            am.dispatchMediaKeyEvent(KeyEvent(t, t, KeyEvent.ACTION_UP, code, 0))
        }
        return when (action) {
            "pause" -> { key(KeyEvent.KEYCODE_MEDIA_PAUSE); "Paused" }
            "play" -> { key(KeyEvent.KEYCODE_MEDIA_PLAY); "Playing" }
            "play_pause" -> { key(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE); "Play/pause" }
            "next" -> { key(KeyEvent.KEYCODE_MEDIA_NEXT); "Next" }
            "previous" -> { key(KeyEvent.KEYCODE_MEDIA_PREVIOUS); "Previous" }
            "volume_up" -> { am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_RAISE, AudioManager.FLAG_SHOW_UI); "Volume up" }
            "volume_down" -> { am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_LOWER, AudioManager.FLAG_SHOW_UI); "Volume down" }
            "mute" -> { am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_MUTE, AudioManager.FLAG_SHOW_UI); "Muted" }
            "unmute" -> { am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_UNMUTE, AudioManager.FLAG_SHOW_UI); "Unmuted" }
            else -> throw IllegalArgumentException("Unknown media action")
        }
    }
}
