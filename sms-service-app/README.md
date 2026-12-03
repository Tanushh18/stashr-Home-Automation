# Stashr SMS Service

> **Repository ownership:** This is the canonical standalone SMS Service Android app inside `Tanushh18/stashr-Home-Automation`. It is independent of `hub-app/` and `mobile/`; the Stashr workflow builds it as a separate APK.

A standalone Android companion app for Stashr. It is intentionally separate from the Stashr Hub app and the main Stashr mobile app.

## What it does

- Keeps a registered phone available as a SIM-based SMS sender for work queued by Stashr.
- Supports normal SMS delivery and OTP display/notification mode.
- Reports send results and carrier delivery receipts to Stashr.
- Uses a long-poll while active, then sleeps between short status checks to reduce battery use.
- Restarts after reboot when the user has enabled the service.
- Stores a minimal local send history; message bodies are not stored in the history.

The Android app communicates only with the Stashr API. Website relays and campaign integrations enqueue work in Stashr; they do not connect to the phone directly.

## Install and setup

1. Install **Stashr SMS Service** on the Android phone that has the SIM.
2. Open it and tap **Set SMS key**. Enter the exact value configured as `SMS_KEY` on the Stashr server. The key is stored only in the app's private preferences.
3. Grant the Android **Send SMS** permission and notifications when requested.
4. Tap **Allow background running** and exempt the app from battery optimisation, so the phone can wake for queued work.
5. Tap **Start service**. The status screen reports whether the phone is online, sleeping, or stopped.

Do not run an old GgnHome SMS Service instance on the same phone at the same time; stop/uninstall the legacy app after the Stashr version has been configured and tested. The Stashr build uses a new Android application ID, so it installs as a new app rather than silently replacing the legacy package.

## Server contract

The phone uses:

- `GET /api/sms-gateway/next?wait=25`
- `GET /api/sms-gateway/status`
- `POST /api/sms-gateway/:id/result`
- `POST /api/sms-gateway/:id/delivery`

Authentication is `Authorization: Bearer <SMS_KEY>`, with the device identity in `X-Device-Id` and `X-Device-Name`.

See [Stashr SMS service documentation](../docs/SMS_SERVICE.md).

## Build

The project is built independently by [`.github/workflows/sms-service-apk.yml`](../.github/workflows/sms-service-apk.yml). The release workflow uses the Stashr repository's standard Android signing secrets when present. If `SMS_KEY` is not configured as a GitHub Actions secret, the APK can still be installed and configured using **Set SMS key**; the build will warn that no production key was embedded.

Required signing secrets for stable signed updates:
- `ANDROID_KEYSTORE_BASE64`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

Optional build secrets:
- `SMS_KEY` — the same value as the Stashr server's `SMS_KEY`
- `SMS_STASHR_SERVERS` — comma-separated HTTPS Stashr API origins, tried in priority order

The application ID is `com.tanush.stashr.smsservice`, version `1.0.0`, version code `1`.
