package com.tanush.stashr.hub.linkedin

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/**
 * "Stashr Hub" in LinkedIn's share sheet: LinkedIn sends the job's own link here (EXTRA_TEXT) with the job's title.
 * The link and title are kept for LinkedInRunner.captureLink, which reads them right after it shares a job. Nothing is shown.
 */
class LinkShareActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val i: Intent? = intent
        val text = i?.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
        val title = i?.getStringExtra(Intent.EXTRA_TITLE) ?: i?.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty()
        val url = Regex("https://(?:www\\.)?linkedin\\.com/jobs/view/\\d{6,15}/?").find(text)?.value.orEmpty()
        getSharedPreferences(PREFS, MODE_PRIVATE).edit()
            .putString("url", url).putString("title", title).putString("text", text.take(400))
            // Any link (a company's job page shared from Chrome): LinkedInRunner.companyLink reads it. The share sheet shows only a title and "Copy URL".
            .putString("curl", Regex("https://[^\\s\"<>]+").find(text)?.value.orEmpty())
            .putLong("at", System.currentTimeMillis()).apply()
        finish()
    }

    companion object { const val PREFS = "li_share" }
}
