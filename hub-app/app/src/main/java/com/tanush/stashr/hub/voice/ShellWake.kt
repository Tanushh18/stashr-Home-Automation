package com.tanush.stashr.hub.voice

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Tunes "Hey Jarvis" from a computer over adb (only the adb shell holds DUMP):
 *   adb shell am broadcast -a com.tanush.stashr.hub.SHELL_WAKE -p <package> --es do test     a detector that only logs (tag StashrWake)
 *   ... --es do stop                                                                       stops that test detector
 *   ... --ef threshold 0.6 --ef strong 0.93                                                changes the trigger levels until restart
 *   ... --es do level                                                                      back to the sensitivity chosen on the dashboard
 *   ... --es cmd "next song"                                                               runs a command through the floating Jarvis
 */
class ShellWake : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        if (i.hasExtra("threshold")) WakeWord.THRESHOLD = i.getFloatExtra("threshold", 0.6f)
        if (i.hasExtra("strong")) WakeWord.STRONG = i.getFloatExtra("strong", 0.93f)
        when (i.getStringExtra("do")) {
            "test" -> { test?.stop(); test = WakeWord(c.applicationContext) { Log.i("StashrWake", "TEST WAKE"); test?.start() }.also { it.start() } }
            "stop" -> { test?.stop(); test = null }
            "level" -> { WakeWord.THRESHOLD = null; WakeWord.STRONG = null }
        }
        i.getStringExtra("cmd")?.takeIf { it.isNotBlank() }?.let { com.tanush.stashr.hub.ui.JarvisBubble.handle(c.applicationContext, it) }
        Log.i("StashrWake", "threshold ${WakeWord.THRESHOLD} strong ${WakeWord.STRONG} listener ${VoiceListener.status()}")
    }
    companion object { @Volatile private var test: WakeWord? = null }
}
