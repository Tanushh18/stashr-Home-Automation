package expo.modules.stashrwebsms

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.database.Cursor
import android.net.Uri
import android.os.Bundle
import androidx.core.content.ContextCompat
import expo.modules.interfaces.permissions.Permissions.askForPermissionsWithPermissionsManager
import expo.modules.interfaces.permissions.PermissionsResponse
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private val smsInbox: Uri = Uri.parse("content://sms/inbox")

private object FederalSmsFilter {
  private val federalSender = Regex("(^|[^A-Z0-9])(FEDBNK|FEDERALBANK|FEDERAL|FEDRAL)([^A-Z0-9]|$)", RegexOption.IGNORE_CASE)
  private val transaction = Regex("\\b(debited|credited|withdrawn|spent|received|deposited)\\b", RegexOption.IGNORE_CASE)
  private val amount = Regex("(?:Rs\\.?|INR|₹)\\s*[\\d,]+(?:\\.\\d{1,2})?", RegexOption.IGNORE_CASE)
  private val otp = Regex("\\b(otp|one[ -]?time password|verification code)\\b", RegexOption.IGNORE_CASE)
  fun matches(sender: String?, body: String?): Boolean {
    val text = body.orEmpty().replace(Regex("\\s+"), " ").trim()
    if (text.isEmpty() || otp.containsMatchIn(text)) return false
    val bank = federalSender.containsMatchIn(sender.orEmpty()) || text.contains("Federal Bank", ignoreCase = true)
    return bank && transaction.containsMatchIn(text) && amount.containsMatchIn(text)
  }
  fun cut(body: String?): String = body.orEmpty().let { if (it.length > 600) it.substring(0, 600) else it }
}

class StashrWebSmsModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private fun hasReadPermission(): Boolean =
    ContextCompat.checkSelfPermission(context, Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED
  private fun column(cursor: Cursor, name: String): Int = cursor.getColumnIndex(name)
  private fun string(cursor: Cursor, index: Int): String? = if (index < 0 || cursor.isNull(index)) null else cursor.getString(index)
  private fun long(cursor: Cursor, index: Int): Long = if (index < 0 || cursor.isNull(index)) 0L else cursor.getLong(index)

  override fun definition() = ModuleDefinition {
    Name("StashrWebSms")
    Function("hasPermission") { hasReadPermission() }
    AsyncFunction("requestPermission") { promise: Promise ->
      askForPermissionsWithPermissionsManager(
        appContext.permissions,
        object : Promise {
          override fun resolve(value: Any?) {
            promise.resolve(if (value is Bundle) value.getBoolean(PermissionsResponse.GRANTED_KEY) else value)
          }
          override fun reject(code: String?, message: String?, cause: Throwable?) = promise.reject(code, message, cause)
        },
        Manifest.permission.READ_SMS
      )
    }
    // Cursor by date + local SMS row ID prevents skipping messages with the same timestamp.
    AsyncFunction("readBankSms") { sinceMs: Double, limit: Int, afterId: Double ->
      if (!hasReadPermission()) throw CodedException("E_SMS_PERMISSION", "Allow Stashr Web to read SMS first.", null)
      val since = if (sinceMs.isNaN() || sinceMs < 0) 0L else sinceMs.toLong()
      val id = if (afterId.isNaN() || afterId < 0) -1L else afterId.toLong()
      val maximum = if (limit <= 0) 200 else limit.coerceAtMost(200)
      val rows = ArrayList<Map<String, Any>>(maximum)
      val selection = "(date > ?) OR (date = ? AND _id > ?)"
      val args = arrayOf(since.toString(), since.toString(), id.toString())
      val cursor = context.contentResolver.query(smsInbox, arrayOf("_id", "address", "body", "date"), selection, args, "date ASC, _id ASC")
      cursor?.use { c ->
        val iId = column(c, "_id")
        val iAddress = column(c, "address")
        val iBody = column(c, "body")
        val iDate = column(c, "date")
        while (c.moveToNext() && rows.size < maximum) {
          val address = string(c, iAddress)
          val body = string(c, iBody)
          if (!FederalSmsFilter.matches(address, body)) continue
          val rowId = long(c, iId)
          val date = long(c, iDate)
          if (rowId < 0 || date < since) continue
          rows.add(mapOf("id" to rowId.toDouble(), "address" to (address ?: ""), "body" to FederalSmsFilter.cut(body), "date" to date.toDouble()))
        }
      }
      rows
    }
  }
}
