# Stashr Incoming SMS Microservice (Android)

A small, standalone Android companion for **incoming Federal Bank transaction SMS only**. It connects to the signed-in Stashr account and forwards matching inbox messages to the existing Stashr Money API. It contains no SMS-sending code and requests no `SEND_SMS` permission.

## What it does

- Sign in to Stashr once using the normal account login (including an optional authenticator code when two-factor authentication is enabled).
- Ask the phone owner for Android `READ_SMS` and `RECEIVE_SMS` permission with an explanation before enabling sync.
- Read matching messages from the SMS inbox after the start date selected in Stashr Money. The Federal Bank sender/body filter recognises `fed` and `fdrl` aliases case-insensitively and excludes messages explicitly marked as OTPs.
- Upload messages in batches of at most 200 to the existing authenticated `POST /expenses/sms` endpoint. Stashr performs parsing, categorisation, duplicate detection, statement matching and storage on the server.
- Report the result to `POST /expenses/sync-done`, so the existing Money dashboard can display the sync result.
- Trigger a one-time sync after a matching `SMS_RECEIVED` broadcast and keep a 15-minute WorkManager fallback. Android may defer scheduled background work depending on battery and device policy.
- Store the session token encrypted with an AES-GCM key held by Android Keystore. Store only the sync cursor and status locally; SMS bodies are not written to app preferences or logs.

## What it does not do

- It does not send SMS, read sent messages, access contacts, or act as a remote SMS gateway.
- It does not hide itself from Android's installed-app list, suppress Android permission controls, or bypass OS restrictions.
- It does not guarantee an exact 15-minute run. Android owns background scheduling and can defer work; a matching incoming SMS normally queues a prompt sync when the OS delivers the SMS broadcast.

## Setup on a phone

1. Download and install `stashr-sms-sync.apk` from the Stashr SMS Sync GitHub release.
2. Open **Stashr SMS Sync** and sign in with the same Stashr account used by Stashr Web.
3. Approve the SMS permissions when Android asks. Both `READ_SMS` and `RECEIVE_SMS` are required for inbox reading and arrival-triggered sync.
4. If Android blocks the permission for a sideloaded APK, open Android **Settings → Apps → Stashr SMS Sync → ⋮ → Allow restricted settings**, then return to the app and grant SMS permissions. The exact wording varies by Android version/device.
5. Choose the initial read-back date in Stashr Money on the website. The companion only reads messages from that date onward.
6. Leave **Background sync enabled**. The website's existing Money **Refresh** request is acknowledged on the next scheduled check if the phone is not currently running a sync.

The app screen has Sync now, Pause, Resume and Disconnect controls. Pause cancels scheduled reads. Disconnect revokes the session on the server when online, removes the encrypted token and stops scheduled work. Android Settings can always be used to revoke SMS permission or uninstall the app.

## Stashr API integration

This app uses the existing API routes and does not require a new backend service or database:

- `POST /login` with `client: "mobile"` for an account session token.
- `GET /registry/stashr` to refresh the known HTTPS API base URLs.
- `GET /expenses/settings` for the server-owned start date, categories/rules, sync request and rescan token.
- `POST /expenses/sms` with up to 200 `{ address, body, date }` messages per request.
- `POST /expenses/sync-done` to publish the result.
- `GET /logout` when the user disconnects.

The API token is per-user, not a shared SMS gateway secret. All traffic is HTTPS and uses the existing bearer-token authentication. No password is retained after login.

## Build and tests

Requirements: JDK 17, Android SDK Platform 35, Android Build Tools, and Gradle 8.9.

```bash
cd microservice
gradle testDebugUnitTest assembleRelease --no-daemon
```

The repository workflow `.github/workflows/microservice-sms-sync.yml` runs JVM unit tests, builds the APK, verifies the APK signature and uploads a downloadable workflow artifact for branch builds. A build from `main` also publishes the APK as a GitHub Release asset.

Stable release download URL after the first successful `main` release:

`https://github.com/Tanushh18/stashr-Home-Automation/releases/latest/download/stashr-sms-sync.apk`

## Local state

Only the encrypted login token (Android Keystore protected), account email, read cursor, rescan token and a short sync result are stored by this app. Message bodies are passed directly from the inbox reader to the existing HTTPS API request and are not persisted by this microservice.
