package com.tanush.stashr.hub

import com.tanush.stashr.hub.core.AppLauncher
import com.tanush.stashr.hub.core.AppLauncher.Candidate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AppLauncherTest {
    private val apps = listOf(
        Candidate("com.google.android.youtube", "YouTube"), Candidate("com.google.android.apps.youtube.music", "YouTube Music"),
        Candidate("com.whatsapp.w4b", "WhatsApp Business"), Candidate("com.android.chrome", "Chrome"),
        Candidate("com.sec.android.app.camera", "Camera"), Candidate("in.startv.hotstar", "JioHotstar"), Candidate("com.netflix.mediaclient", "Netflix")
    )

    @Test fun spokenNamesFindTheirApp() {
        assertEquals("com.google.android.youtube", AppLauncher.pick("youtube", apps)?.pkg)
        assertEquals("com.google.android.youtube", AppLauncher.pick("You Tube", apps)?.pkg)
        assertEquals("com.google.android.apps.youtube.music", AppLauncher.pick("youtube music app", apps)?.pkg)
        assertEquals("com.whatsapp.w4b", AppLauncher.pick("whatsapp", apps)?.pkg)           // only Business is installed
        assertEquals("in.startv.hotstar", AppLauncher.pick("hotstar", apps)?.pkg)
        assertEquals("com.sec.android.app.camera", AppLauncher.pick("the camera", apps)?.pkg)
        assertEquals("com.netflix.mediaclient", AppLauncher.pick("Netflix", apps)?.pkg)
    }

    @Test fun unknownNamesFindNothing() {
        assertNull(AppLauncher.pick("spotify", apps))
        assertNull(AppLauncher.pick("", apps))
        assertNull(AppLauncher.pick("x", apps))
    }
}
