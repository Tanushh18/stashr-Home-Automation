package com.tanush.stashr.smssync

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

/** Minimal setup/status screen. The service remains visible and manageable in Android Settings. */
class MainActivity : Activity() {
    private val executor = Executors.newSingleThreadExecutor()
    private lateinit var content: LinearLayout
    private var emailField: EditText? = null
    private var passwordField: EditText? = null
    private var codeField: EditText? = null
    private var connectButton: Button? = null

    private val navy = 0xFF123C59.toInt()
    private val teal = 0xFF13A89E.toInt()
    private val ink = 0xFF20303D.toInt()
    private val muted = 0xFF657582.toInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = navy
        render()
    }

    override fun onResume() {
        super.onResume()
        if (::content.isInitialized) render()
    }

    override fun onDestroy() {
        executor.shutdown()
        super.onDestroy()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun render() {
        content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(20), dp(20), dp(24))
        }
        val title = TextView(this).apply {
            text = "Stashr SMS Sync"
            textSize = 25f
            setTextColor(navy)
            typeface = Typeface.DEFAULT_BOLD
        }
        content.addView(title)
        content.addView(TextView(this).apply {
            text = "Incoming bank SMS → Stashr Money"
            textSize = 14f
            setTextColor(muted)
            setPadding(0, dp(4), 0, dp(16))
        })

        val token = TokenVault.read(this)
        if (token.isNullOrBlank()) renderLogin() else renderDashboard()

        setContentView(ScrollView(this).apply {
            isFillViewport = true
            addView(content)
        })
    }

    private fun renderLogin() {
        addText("Connect once with your Stashr account. Your password is used only for sign-in and is not saved on this phone.", muted)
        emailField = editText("Stashr email", false)
        passwordField = editText("Password", true)
        codeField = editText("Authenticator code (only when 2FA is enabled)", false).apply {
            inputType = android.text.InputType.TYPE_CLASS_NUMBER
        }
        connectButton = button("Connect Stashr") {
            signIn()
        }
        content.addView(connectButton)
        addSpace(12)
        addText("This companion reads only matching incoming bank SMS from the phone inbox. It does not send SMS, access contacts, or read other app data.", muted)
        addText("After connecting, Android will ask you to grant SMS access. You can pause or disconnect the sync here at any time.", muted)
    }

    private fun renderDashboard() {
        val prefs = AppPreferences.store(this)
        val enabled = prefs.getBoolean(AppPreferences.ENABLED, false)
        val email = prefs.getString(AppPreferences.EMAIL, "your Stashr account") ?: "your Stashr account"
        val lastRun = prefs.getLong(AppPreferences.LAST_RUN, 0L)
        val lastStatus = prefs.getString(AppPreferences.LAST_STATUS, "Not synced yet") ?: "Not synced yet"
        val permission = SmsInboxReader.hasPermissions(this)

        addCardTitle("Connected account")
        addText(email, ink)
        addSpace(12)
        addCardTitle("Sync status")
        addText(if (!permission) "SMS permission needed" else if (enabled) "Background sync enabled" else "Paused", if (enabled && permission) teal else muted)
        addText(lastStatus, ink)
        if (lastRun > 0) addText("Last check: ${SimpleDateFormat("dd MMM yyyy, HH:mm", Locale.getDefault()).format(Date(lastRun))}", muted)
        addText(
            "New matching SMS can trigger a sync. A 15-minute periodic check is the fallback; Android may defer background work to save battery.",
            muted
        )
        addSpace(12)

        if (!permission) {
            content.addView(button("Grant SMS access & enable sync") { requestSmsAccess() })
            content.addView(button("Open Android app settings") { openAppSettings() })
        } else if (enabled) {
            content.addView(button("Sync now") { SyncWorker.enqueueNow(this); render() })
            content.addView(button("Pause background sync") { SyncWorker.disable(this); render() })
        } else {
            content.addView(button("Resume background sync") { SyncWorker.enable(this); render() })
        }
        addSpace(8)
        content.addView(button("Disconnect Stashr account") { confirmDisconnect() })
        addText("To fully remove this companion, uninstall Stashr SMS Sync from Android Settings. Pausing here stops its scheduled reads.", muted)
    }

    private fun signIn() {
        val email = emailField?.text?.toString()?.trim().orEmpty()
        val password = passwordField?.text?.toString().orEmpty()
        val code = codeField?.text?.toString()?.trim().orEmpty()
        if (email.isBlank() || password.isBlank()) {
            showMessage("Enter your Stashr email and password.")
            return
        }
        connectButton?.isEnabled = false
        connectButton?.text = "Connecting…"
        executor.execute {
            try {
                StashrApi.refreshServers(this)
                val response = StashrApi.login(this, email, password, code)
                val token = response.optString("token")
                if (token.isBlank()) throw IllegalStateException("Stashr did not return a session token. Please try again.")
                TokenVault.save(this, token)
                AppPreferences.store(this).edit()
                    .putString(AppPreferences.EMAIL, response.optString("email", email))
                    .apply()
                runOnUiThread {
                    passwordField?.setText("")
                    render()
                    requestSmsAccess()
                }
            } catch (e: StashrApiException) {
                val message = if (e.payload.optBoolean("twoFactorRequired", false)) {
                    "Two-factor authentication is enabled. Enter the current authenticator code and connect again."
                } else e.message ?: "Could not connect."
                runOnUiThread {
                    connectButton?.isEnabled = true
                    connectButton?.text = "Connect Stashr"
                    showMessage(message)
                    codeField?.requestFocus()
                }
            } catch (e: Exception) {
                runOnUiThread {
                    connectButton?.isEnabled = true
                    connectButton?.text = "Connect Stashr"
                    showMessage(e.message ?: "Could not connect to Stashr.")
                }
            }
        }
    }

    private fun requestSmsAccess() {
        if (SmsInboxReader.hasPermissions(this)) {
            SyncWorker.enable(this)
            render()
            return
        }
        AlertDialog.Builder(this)
            .setTitle("Allow incoming SMS access")
            .setMessage(
                "Stashr SMS Sync needs READ_SMS to find matching bank transaction messages and RECEIVE_SMS to start a sync when a new matching SMS arrives. Message text is sent only to your signed-in Stashr Money account over HTTPS. No outgoing SMS permission is requested."
            )
            .setPositiveButton("Continue") { _, _ ->
                requestPermissions(
                    arrayOf(Manifest.permission.READ_SMS, Manifest.permission.RECEIVE_SMS),
                    REQUEST_SMS_PERMISSIONS
                )
            }
            .setNegativeButton("Not now", null)
            .show()
    }

    @Deprecated("Android permission callback")
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQUEST_SMS_PERMISSIONS) return
        if (SmsInboxReader.hasPermissions(this)) {
            SyncWorker.enable(this)
            render()
        } else {
            SyncWorker.disable(this)
            AlertDialog.Builder(this)
                .setTitle("SMS access is not enabled")
                .setMessage(
                    "On some Android versions, sideloaded apps need you to enable ‘Allow restricted settings’ on the app info page before SMS permission can be granted. You can also grant SMS access later from Android Settings."
                )
                .setPositiveButton("Open app settings") { _, _ -> openAppSettings() }
                .setNegativeButton("Close", null)
                .show()
            render()
        }
    }

    private fun confirmDisconnect() {
        AlertDialog.Builder(this)
            .setTitle("Disconnect Stashr?")
            .setMessage("This stops background sync and removes the saved sign-in token from this phone. Already synced transactions remain in Stashr Money.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Disconnect") { _, _ ->
                SyncWorker.disable(this)
                executor.execute {
                    try { StashrApi.request(this, "/logout", authenticated = true) } catch (_: Exception) { }
                    TokenVault.clear(this)
                    AppPreferences.store(this).edit()
                        .remove(AppPreferences.EMAIL)
                        .remove(AppPreferences.CURSOR)
                        .remove(AppPreferences.RESCAN_TOKEN)
                        .apply()
                    runOnUiThread { render() }
                }
            }
            .show()
    }

    private fun openAppSettings() {
        startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = Uri.fromParts("package", packageName, null)
        })
    }

    private fun editText(hintText: String, password: Boolean): EditText = EditText(this).apply {
        hint = hintText
        setSingleLine(true)
        textSize = 15f
        setTextColor(ink)
        inputType = if (password) {
            android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD
        } else android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
        content.addView(this, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(52)).apply {
            bottomMargin = dp(8)
        })
    }

    private fun button(label: String, action: () -> Unit): Button = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 15f
        setTextColor(navy)
        setOnClickListener { action() }
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(50)).apply {
            bottomMargin = dp(8)
        }
    }

    private fun addText(value: String, color: Int) {
        content.addView(TextView(this).apply {
            text = value
            textSize = 14f
            setTextColor(color)
            setPadding(0, dp(3), 0, dp(6))
        })
    }

    private fun addCardTitle(value: String) {
        content.addView(TextView(this).apply {
            text = value
            textSize = 16f
            setTextColor(navy)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(0, dp(10), 0, dp(5))
        })
    }

    private fun addSpace(height: Int) {
        content.addView(View(this), LinearLayout.LayoutParams(1, dp(height)))
    }

    private fun showMessage(message: String) {
        AlertDialog.Builder(this).setMessage(message).setPositiveButton("OK", null).show()
    }

    companion object {
        private const val REQUEST_SMS_PERMISSIONS = 41
    }
}
