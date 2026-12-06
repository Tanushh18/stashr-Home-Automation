# ShineOne Leads Android

A separate Android shell for the existing Leads portal. It loads the existing web UI unchanged, uses the Leads app artwork, bridges native Android contacts, stores the rotated Leads refresh session in Android SecureStore, and retries a quiet contacts sync whenever the app returns to the foreground (only after the user has granted Contacts permission).

## Contact behaviour
- Sign in through the existing Leads login screen.
- Tap **Sync contacts** once and choose **Sync from this phone** to grant Android Contacts permission.
- Contacts whose saved name contains the word "lead" are uploaded to the existing `/leads-app/contacts/sync` endpoint; the word is removed from the uploaded name.
- After permission is granted, the app attempts a quiet sync on launch/foreground. Android may defer background work; it is not a continuous always-running service.
- The existing web UI remains the source of truth for leads, statuses, reminders, filters, Call and WhatsApp actions.

## Build
The workflow `.github/workflows/shineone-leads-apk.yml` builds an APK on changes to `leads-mobile/**`. It publishes a versioned GitHub Release (never marked latest, so Stashr's updater is not affected) and a 30-day Actions artifact. It uses the same persistent Android signing secrets as the other apps in this repository.

## OTA
The Leads screens and business logic are served from the website and therefore update when the website deploys. Native-shell changes require a new APK release; the workflow creates a versioned release for each change. This avoids mixing Leads releases with Stashr's Expo Updates channel.
