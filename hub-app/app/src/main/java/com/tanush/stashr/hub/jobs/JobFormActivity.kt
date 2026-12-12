package com.tanush.stashr.hub.jobs

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.view.KeyEvent
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The Hub's own browser for company-site job forms (JobFormRunner drives it). Plain web pages only: no file picker, camera,
 * microphone, location or pop-up windows; links to other apps (intent:, mailto:, market:) are not followed; a page's alert or
 * "leave this page?" dialog is answered without stopping the run. Pressing Back closes it, which stops the run.
 */
class JobFormActivity : Activity() {
    lateinit var web: WebView
        private set
    @Volatile var loading = false
        private set
    @Volatile var finishedAt = 0L
        private set
    @Volatile var closed = false
        private set
    /** The last alert / confirm text a page showed (for the run log; never followed). */
    @Volatile var lastDialog = ""

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        web = WebView(this)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)          // a target=_blank link or window.open loads here, in the same page
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = true
            setSupportZoom(false)
            builtInZoomControls = false
            useWideViewPort = true
            loadWithOverviewMode = true
            @Suppress("DEPRECATION") saveFormData = false
            setGeolocationEnabled(false)
        }
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true)
        web.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) { loading = true }
            override fun onPageFinished(view: WebView, url: String?) { loading = false; finishedAt = System.currentTimeMillis() }
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val s = request.url.scheme?.lowercase() ?: ""
                return s != "http" && s != "https"          // never leave for another app
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(v: WebView, cb: ValueCallback<Array<Uri>>, p: FileChooserParams): Boolean { cb.onReceiveValue(null); return true }
            override fun onPermissionRequest(request: PermissionRequest) { request.deny() }
            override fun onJsAlert(view: WebView, url: String?, message: String?, result: JsResult): Boolean { lastDialog = (message ?: "").take(200); result.confirm(); return true }
            override fun onJsConfirm(view: WebView, url: String?, message: String?, result: JsResult): Boolean { lastDialog = (message ?: "").take(200); result.cancel(); return true }
            override fun onJsBeforeUnload(view: WebView, url: String?, message: String?, result: JsResult): Boolean { result.confirm(); return true }
        }
        setContentView(web)
        current = this
        opened?.complete(this)
    }

    /**
     * A key the page does not use comes back to the window, and Android turns an unused Escape into Back, which closed the form
     * in the middle of filling a dropdown. Escape (and that stand-in Back) stops here; your own Back button still closes it.
     */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_ESCAPE) return true
        if (event.keyCode == KeyEvent.KEYCODE_BACK && event.flags and KeyEvent.FLAG_FALLBACK != 0) return true
        return super.dispatchKeyEvent(event)
    }

    override fun onDestroy() {
        closed = true
        if (current === this) current = null
        try { web.stopLoading(); web.destroy() } catch (e: Exception) { }
        super.onDestroy()
    }

    companion object {
        @Volatile var current: JobFormActivity? = null
            private set
        @Volatile private var opened: CompletableDeferred<JobFormActivity>? = null

        /** Opens (or reuses) the form window and waits for it, at most 15 s. */
        suspend fun open(ctx: Context): JobFormActivity {
            current?.let { if (!it.closed && !it.isFinishing) return it }
            val d = CompletableDeferred<JobFormActivity>()
            opened = d
            ctx.startActivity(Intent(ctx, JobFormActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION))
            return withTimeoutOrNull(15_000) { d.await() } ?: throw IllegalStateException("The form window did not open")
        }

        fun close() { current?.let { a -> a.runOnUiThread { try { a.finish() } catch (e: Exception) { } } } }
    }
}
