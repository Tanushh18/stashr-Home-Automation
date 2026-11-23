# Learning the places a phone visits: precise arrivals, named, on Telegram, with almost no battery

Status: plan · 23 Nov 2026 · builds on what is already in the repo (cited below)

## 0. What is asked
The Stashr Location app should send what it hears and sees (nearby Wi-Fi, location points, GPS) to the server, which keeps it in the database and trains a model in the background. The model must be precise when a person arrives home or at any place they visit, know that place's **name**, and tell you on **Telegram**. And it must be the lightest possible on the phone's battery.

## 1. The one rule that makes it cheap: the phone does nothing extra
Every battery cost below is something the phone **already does**. The new feature only rides on it.

| Need | How, at (almost) zero cost | Already in the app |
|---|---|---|
| Wi-Fi nearby | Read Android's **cached** scan list (`wm.scanResults`). Android scans by itself; reading the cache starts no scan and no radio. | `RoomScan.light()` (reads the cache, "costs almost no battery") |
| Which place is the phone at, with no GPS | The **connected network's BSSID** (free, no scan) and the strongest 8–12 cached networks, compared with the place's learned fingerprint | `bssid` is already in every report (`Reporter.kt`, `homeWhere.js`) |
| Notice an arrival without polling | **Android geofences** around learned places (Google Play services does the watching) | `GeofenceWake.kt`: home only today; extend to the top learned places |
| Notice start/stop of travel | Significant-motion sensor + activity recognition | `MotionWake.kt`, `ActivityWake.kt` |
| Quiet while still | No location request when the activity is "still" | `ActivityWake.kt`, `Scheduler.kt` |
| Training | **On the server**, nightly. The phone is not involved. | new |

New radio use is limited to **one Wi-Fi snapshot at the moment a geofence fires** (an event the phone already wakes for), at most one per 30 minutes, which is Android's own background limit.

## 2. Battery budget (measured, not hoped)
Target: **≤ 0.1 % of battery per day** extra, and zero extra wake-ups.

- Scan attachment: ≤ ~300 bytes on an upload that is sent anyway. Sent only when the top-5 networks changed; otherwise the existing tiny "still here" call.
- Geofences: up to 10 learned places (Android allows 100). Re-registered only when the model changes.
- `Cost.kt` gets two counters, `placeScans` and `geofenceWakes`, so the **Battery and accuracy** card shows the real cost of this feature per phone per day.
- Guards, all server-driven in the answer to each report (the app already follows `roomOn` the same way): stop attaching scans below 20 % battery (reuses `lowBatteryNow` logic) or if the feature's measured cost goes above the cap; never call `startScan()` in the background.
- Honest limit: Android decides how often it refreshes the cache. When the cache is old (> 5 min), the snapshot is skipped, never forced.

## 3. What is stored (database)
New collection `place_samples`, one row per report that is sent anyway:

`{ owner, phone, at, lat, lon, acc, speed, act, conn: <hash of connected BSSID>, wifi: [[<hash>, rssi] × up to 12], battery }`

- Network names (SSIDs) are never stored; BSSIDs are hashed with a per-owner salt (`roomLive.hashScan` already does this).
- Kept 120 days (TTL), then deleted. Per-phone pause and a delete-everything button.
- Coordinates and fingerprints stay in your database; nothing is sent to an outside service.

## 4. The model (server, background)
**Stays → places → fingerprints**, in four stages, all pure functions with tests.

1. **Stays.** A stay is the phone staying within an adaptive radius (the larger of 60 m and 2× the fix accuracy) for ≥ 5 minutes, from fixes and "still here" calls. Reuses `homeInsights.stops` (today 150 m / 20 min, for the Insights card) with finer settings.
2. **Places.** Cluster stays (density-based, ε ≈ 100 m, ≥ 3 stays on ≥ 2 days).
   - Two clusters close in GPS but with **different Wi-Fi** are different places (two buildings, two floors).
   - Two clusters far apart in GPS but with the **same Wi-Fi** are one place (a campus).
3. **Fingerprint per place:** for each network, how often it is heard during stays (fraction), its mean signal and spread; plus the place's centre (median), radius (90th percentile of stay distances + margin), typical hours of the week and typical stay length.
4. **Recognition (live, cheap):** score each place from GPS closeness × Wi-Fi overlap (frequency-weighted, signal-aware; the kernel maths already in `roomModel.js`) × a gentle prior from the hour of the week. Output a confidence that sums to 1; "unknown" if no place is above 0.6.

**Arrive/leave state machine per phone** (hysteresis, so one noisy reading never fires):
`AWAY → ARRIVING → AT(place) → LEAVING → AWAY`
- Arrive: geofence entry **and** fingerprint ≥ 0.8, or two consecutive agreeing readings ≥ 0.7. The event time is **when the stay began** (the first agreeing reading), not when the report arrived.
- Leave: two readings that no longer match, or a fix beyond radius + margin (reuses `placeTrail.leaveCheck`).
- Indoors where GPS drifts, Wi-Fi decides. In the open where Wi-Fi is sparse, GPS decides.

This directly fixes the 23 Nov Office case: the phone parked 70 m from the 50 m circle at 09:56 and was only counted at 10:09. A stay plus a fingerprint says "arrived" at 09:56.

**Training and honesty**
- Nightly retraining, incremental, in the existing scheduler. Cost to the phone: none.
- **Leave-one-day-out cross-validation** gives, per place, precision, recall and the median arrival-time error. A new model replaces the old one only if it is not worse (the same guard idea as `roomModel`'s `guard`).
- Shown on the Battery and accuracy card next to the cost, so you can see "Office: 97 % right, arrival within 1.5 min".

## 5. Names
Order of preference, all offline except the last (off by default):
1. Match your saved **Places** (Office etc.) and the home spot → the name you already gave.
2. Ask you **on Telegram** the first time a new place has 3 visits: "📍 Parveen keeps stopping near here (4 visits, usually mornings). What is it?" with buttons **Office · School · Gym · Market · Relative · Skip**, or reply `/place <name>`.
3. Rename, merge or delete from the website's Places card.
4. Optional: name from a map lookup. It sends coordinates to an outside service, so it is off unless you switch it on.

## 6. Telegram
- `📍 Parveen reached Office · 10:09 · 94 % sure (GPS + Wi-Fi)` with a **Wrong place** button. A tap becomes a training label (like `/galat`, which exists).
- `🚪 Parveen left Office · stayed 8 h 52 min`
- New place proposals (above) and a weekly digest "2 places learned, accuracy 96 %".
- Per-person switches, quiet hours, deduplication, and one message per event (the existing `notifyEvent`).
- The same precise arrival time feeds the existing place automations (the WhatsApp "reached office" window), so a message is judged on when you really arrived.

## 7. Phases
| # | What | Where | Verified how |
|---|---|---|---|
| 1 | Sample store, stays, clustering, fingerprints, recognition, state machine, nightly training, Telegram events and naming. Works today with what phones already send (GPS + connected BSSID, and the scans of phones with Room location on). | server | A simulated family (home, office, school, a market, 30 days, noisy GPS, Wi-Fi) in unit tests: accuracy, arrival-time error, no false arrivals while driving past |
| 2 | App: attach the cached scan to reports; geofences for the top learned places; connected-BSSID fast path; `Cost.kt` counters | `where-app` (Kotlin) | Kotlin unit tests, then a real phone; needs an APK build and release |
| 3 | Places card: map, names, merge, accuracy; Telegram naming buttons | client | Rendered and tested |
| 4 | Tune on real data from your family; tighten thresholds from the cross-validation | server | The accuracy card |

## 8. Success measures (reported by the system itself)
- Arrival detected within **2 minutes** (median) at a known place
- **≥ 95 %** of arrival messages name the right place; wrong-place < 2 %
- No arrival message for a place driven past
- A new regular place suggested after **3 visits**
- Extra battery **≤ 0.1 % per day**, shown per phone

## 9. Honest limits
- Learning needs about **1–2 weeks** of normal life; early arrivals use GPS only.
- Android limits Wi-Fi scanning in the background; the plan reads the cache and never forces a scan, so a snapshot is sometimes skipped.
- Geofences need Google Play services (as home already does); without them the motion sensor and timed checks keep working as today.
- Phase 2 changes the Android app, which I cannot compile or run in the build environment used for this repository's server work; it must go through the `where-apk` workflow and a test on a real phone. Phase 1 needs no app change.
- Android only; there is no iOS Location app.
