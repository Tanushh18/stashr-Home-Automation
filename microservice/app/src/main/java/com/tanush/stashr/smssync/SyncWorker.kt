package com.tanush.stashr.smssync

import android.content.Context
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

class SyncWorker(context: Context, parameters: WorkerParameters) : Worker(context, parameters) {
    override fun doWork(): Result {
        val context = applicationContext
        val prefs = AppPreferences.store(context)
        if (!prefs.getBoolean(AppPreferences.ENABLED, false)) return Result.success()
        if (TokenVault.read(context).isNullOrBlank()) return finishWithSkip("Sign in to Stashr again.")

        return try {
            val settings = StashrApi.request(context, "/expenses/settings")
            if (!settings.optBoolean("configured", false)) return finishWithSkip("Finish setting up Stashr Money first.")
            val startDate = settings.optString("startDate", "")
            if (settings.optBoolean("needsStartDate", false) || startDate.isBlank()) {
                return finishWithSkip("Choose how far back Stashr should read first.")
            }
            if (!SmsInboxReader.hasPermissions(context)) {
                return finishWithSkip("Allow SMS access in Android settings to continue syncing.")
            }

            val serverRescan = settings.optLong("rescanToken", 0L).toString()
            val previousRescan = prefs.getString(AppPreferences.RESCAN_TOKEN, "0") ?: "0"
            val rescanning = serverRescan != "0" && serverRescan != previousRescan
            val localCursor = if (rescanning) 0L else prefs.getLong(AppPreferences.CURSOR, 0L)
            val since = SmsSyncPolicy.sinceMillis(startDate, localCursor)
            val messages = SmsInboxReader.readSince(context, since)

            var added = 0
            var flagged = 0
            var duplicates = 0
            var cursor = localCursor
            for (batch in SmsSyncPolicy.batches(messages)) {
                val rows = JSONArray()
                batch.forEach { sms ->
                    rows.put(JSONObject()
                        .put("address", sms.address)
                        .put("body", sms.body)
                        .put("date", sms.date))
                }
                val response = StashrApi.request(
                    context,
                    "/expenses/sms",
                    method = "POST",
                    body = JSONObject().put("messages", rows),
                    timeoutMs = 60_000
                )
                if (response.optBoolean("needsStartDate", false)) {
                    return finishWithSkip("Choose how far back Stashr should read first.")
                }
                added += response.optInt("added", 0).coerceAtLeast(0)
                flagged += response.optInt("flagged", 0).coerceAtLeast(0)
                duplicates += response.optInt("duplicates", 0).coerceAtLeast(0)
                val batchLastDate = batch.lastOrNull()?.date ?: cursor
                cursor = SmsSyncPolicy.advanceCursor(cursor, batchLastDate, response.optLong("lastSmsAt", 0L))
                prefs.edit().putLong(AppPreferences.CURSOR, cursor).apply()
            }

            if (rescanning) prefs.edit().putString(AppPreferences.RESCAN_TOKEN, serverRescan).apply()
            val summary = JSONObject()
                .put("added", added)
                .put("flagged", flagged)
                .put("duplicates", duplicates)
            StashrApi.request(context, "/expenses/sync-done", "POST", JSONObject().put("result", summary))
            prefs.edit()
                .putLong(AppPreferences.LAST_RUN, System.currentTimeMillis())
                .putString(AppPreferences.LAST_STATUS, if (messages.isEmpty()) "Up to date — no matching new bank SMS." else "Sync complete.")
                .putInt(AppPreferences.LAST_ADDED, added)
                .putInt(AppPreferences.LAST_FLAGGED, flagged)
                .putInt(AppPreferences.LAST_DUPLICATES, duplicates)
                .apply()
            Result.success()
        } catch (e: StashrApiException) {
            if (e.statusCode == 401) {
                prefs.edit().putString(AppPreferences.LAST_STATUS, "Stashr session expired. Open this app and sign in again.").apply()
                Result.failure()
            } else if (e.statusCode >= 500 || e.statusCode == 429) {
                saveFailure("Stashr is temporarily unavailable. Will retry.")
                Result.retry()
            } else {
                saveFailure(e.message ?: "Stashr rejected the sync request.")
                Result.failure()
            }
        } catch (e: SecurityException) {
            finishWithSkip("Allow SMS access in Android settings to continue syncing.")
        } catch (e: IOException) {
            saveFailure("No connection to Stashr. Will retry when online.")
            Result.retry()
        } catch (e: Exception) {
            saveFailure("Sync could not finish. Will retry.")
            Result.retry()
        }
    }

    private fun finishWithSkip(reason: String): Result {
        try {
            StashrApi.request(
                applicationContext,
                "/expenses/sync-done",
                "POST",
                JSONObject().put("result", JSONObject().put("skipped", reason))
            )
        } catch (_: Exception) { }
        saveFailure(reason)
        return Result.success()
    }

    private fun saveFailure(message: String) {
        AppPreferences.store(applicationContext).edit()
            .putLong(AppPreferences.LAST_RUN, System.currentTimeMillis())
            .putString(AppPreferences.LAST_STATUS, message.take(180))
            .apply()
    }

    companion object {
        private const val PERIODIC_NAME = "stashr-incoming-sms-periodic"
        private const val IMMEDIATE_NAME = "stashr-incoming-sms-immediate"

        fun enable(context: Context) {
            AppPreferences.setEnabled(context, true)
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val periodic = PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .setBackoffCriteria(androidx.work.BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                PERIODIC_NAME,
                ExistingPeriodicWorkPolicy.UPDATE,
                periodic
            )
            enqueueNow(context)
        }

        fun disable(context: Context) {
            AppPreferences.setEnabled(context, false)
            WorkManager.getInstance(context).cancelUniqueWork(PERIODIC_NAME)
            WorkManager.getInstance(context).cancelUniqueWork(IMMEDIATE_NAME)
        }

        fun enqueueNow(context: Context) {
            AppPreferences.store(context).edit()
                .putString(AppPreferences.LAST_STATUS, "Sync queued; waiting for network.")
                .apply()
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val work: OneTimeWorkRequest = OneTimeWorkRequestBuilder<SyncWorker>()
                .setConstraints(constraints)
                .addTag("stashr-incoming-sms")
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                IMMEDIATE_NAME,
                ExistingWorkPolicy.APPEND_OR_REPLACE,
                work
            )
        }
    }
}
