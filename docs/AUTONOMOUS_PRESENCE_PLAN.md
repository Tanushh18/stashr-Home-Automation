# Stashr Home — Fully Autonomous Presence & Alerts Plan

Status: proposal · Written 23 Nov 2026 after the morning incident below.

## 0. Why this plan exists (the 23 Nov incident)

| Time (IST) | What happened | What should have happened |
|---|---|---|
| 09:14 | Tanush left home (GPS, 0.7 km) | ✅ correct |
| 09:29:44 | Parveen's phone sent **one ±100 m fix** that looked 80 m closer to home while "drive" | ignore it — accuracy too poor |
| 09:29:44 | `etaTick` set `coming = true` after **one** closer fix (`homeAutomation.js:430`) | need sustained approach |
| 09:32 | Parveen left home (2.9 km) | ✅ correct, but `coming` should have died here |
| 09:35:26 | "Parveen (with Tanush) is arriving in 11 mins" — **false**, from a 6-min-old fix (10-min allowance, `:479`) | silence; they were driving *away* (2.3 → 7 km) |
| 09:56 | Phones parked ~70 m from Office | arrival should register here |
| 10:09 | Office "arrive" registered (50 m radius) → outside strict window 09:25–09:55 → WhatsApp **skipped**; Telegram showed only the skip note | arrive at 09:56 → inside window → WhatsApp sent |

Root causes: (1) single noisy fixes can flip state, (2) stale state can fire notices, (3) geofences too tight for parking reality, (4) windows judged against a late detection, (5) the user has no confirmation of what actually went to WhatsApp, (6) no feedback loop turns these mistakes into fixes.

## 1. Goal

The family never configures, babysits or double-checks the system. It:
1. Knows who is home / away / coming / at a place, with **no false "arriving" and no missed arrivals**.
2. Sends the right message to the right channel (TV, tablet, phones, Telegram, WhatsApp) exactly once.
3. Tells the owner on Telegram what it did and did not do, and why.
4. Learns each person's routes, timings and places from its own mistakes and the family's `/galat` `/sahi` taps.

Success targets (measured weekly from `HomeTrainLog`, §7):
- False "arriving" notices: **0 per week** (today: ≥1)
- Missed arrive/leave events (home + places): **< 1 per month**
- Arrival detection lag vs. phone actually stopping: **< 2 min** (today: 13 min at Office)
- ETA error at the 15-min notice: **±3 min for 80 % of trips**
- WhatsApp place message delivered and confirmed: **≥ 99 %**

## 2. Target architecture

```
 Phone (Stashr Where) ──fix+activity+wifi──▶  ① Ingest & clean
 Tablet Wi-Fi scan ───────device list──────▶     (accuracy gate, glitch filter, de-dupe, mate grouping)
                                                     │
                                                     ▼
                                              ② Trip state machine (per person)
                                    HOME ─▶ LEAVING ─▶ AWAY ─▶ HEADING(dest) ─▶ ARRIVING ─▶ AT(place|home)
                                                     │  evidence score, never one fix
                                                     ▼
                                              ③ Destination & ETA
                                    learned places + routines → which destination → road ETA × learned factor
                                                     │
                                                     ▼
                                              ④ Decision & policy
                                    windows, quiet hours, who wants what, dedupe, "say once"
                                                     │
                                                     ▼
                                              ⑤ Delivery with receipts
                                    TV / tablet / phones / Telegram / WhatsApp(tablet) → ack → retry → report
                                                     │
                                                     ▼
                                              ⑥ Learn
                                    HomeTrainLog + feedback + Wi-Fi truth → nightly calibration → weekly report
```

Each stage writes a `HomeTrainLog` row, so every decision can be explained later ("why did it say that?").

## 3. Phase 1 — Stop the false alarms (1–2 days, highest priority)

All in `server/utils/homeAutomation.js` (`etaTick`) with tests in `server/tests/`.

1. **Accuracy gate.** A fix with `acc > 50 m` can never *start* `coming`, never count as an approach step, and never decide arrive/leave. It may only *keep* an existing state.
2. **Sustained approach.** `coming` needs either ≥ 2 consecutive closer fixes totalling ≥ 300 m, or ≥ 3 minutes of decreasing road distance. Drop the "driving + 1 step" shortcut.
3. **Kill on retreat.** Any good fix ≥ 100 m farther than the best recent distance resets `coming` and clears `fired` (today this exists but the stale state still fired).
4. **Fresh evidence to announce.** A notice fires only if the newest fix is < 3 min old *and* that fix itself still says `coming`. Replace the 10-minute allowance at `:479`.
5. **Heading check.** Require the movement bearing to point toward home (within ±60°) over the last 2+ fixes; cheap and kills "drove past near home" cases.
6. **Mate consistency.** When two phones are grouped "together", use the **better** fix (lower accuracy value) of the pair, not whichever reported last.
7. **Regression test** built from the real 23 Nov fixes (exported via `/home/training-data`, coordinates replaced by distances) asserting no notice fires.

## 4. Phase 2 — Places that match real life (2–3 days)

`geoTick` (`homeAutomation.js:200`) and `utils/placeTrail.js`.

1. **Dwell-based arrival.** Arrive = phone speed ≈ 0 / activity `still` or `walk` for ≥ 2 min within **radius + 100 m**, *or* inside the radius. Event time = when it stopped, not when it finally crossed 50 m.
2. **Sensible default radius.** New places default to 150 m; warn in the UI when radius < 100 m.
3. **Auto-learn the real spot.** After 5 arrivals, suggest moving the centre to where the phone actually parks/sits (median of dwell points) and resizing the radius to cover 90 % of them.
4. **Window grace.** Judge windows against the dwell start time and allow a configurable grace (default 15 min). If outside window, Telegram asks: *"Tanush reached Office at 10:09 (window ends 09:55). Send 'Reached office' to *we three* anyway? [Send] [Skip]"* — one tap instead of silent skip.
5. **Telegram on every place event** by default (`tgArrive`/`tgLeave` default true for new places), so the owner always sees the outcome.

## 5. Phase 3 — Destination-aware ETA (1 week)

1. **Destination guess.** From learned places + time-of-day + heading, pick the likely destination (home, Office, school…). Only announce "arriving home" when *home* is the top destination with ≥ 0.7 confidence.
2. **Routine model.** Per person, per weekday bucket: usual leave time, usual route duration, usual destination (already partly in `etaState.leaves`, `calib`, `calibH`). Use it as a prior; e.g. Mon 09:15 → Office, so a morning trip away from home is never "coming home".
3. **ETA blend.** Keep road ETA × learned congestion factor (`utils/etaModel.js`) and add the person's own median for that route/time; publish a range (already computed: `etaLoSec`/`etaHiSec`) and say "about 10–14 mins".
4. **Milestone refresh.** If ETA jumps by > 5 min after a notice, send one correction ("running late, now ~20 mins") instead of silence.

## 6. Phase 4 — Delivery with receipts (3–4 days)

1. **WhatsApp receipts.** The tablet's `send_whatsapp` command returns `sent` / `failed` with a reason; store it on `WaSend` and on the place event.
2. **Telegram confirmation.** Every place message produces one Telegram line: `✅ Sent "Reached office" to we three (10:09)` or `⚠️ Not sent: tablet offline — will retry until 10:39` or `⏭ Skipped: outside window [Send anyway]`.
3. **One message per event across channels.** A single event id dedupes TV / tablet / phones / Telegram (today separate `claim` keys can still double-say).
4. **Health watchdog.** If the tablet is offline > 10 min during any place window, Telegram warns *before* the window, not after.
5. **Inbound Telegram log.** Save what the family types to the bot (minus PINs and `/pass`) in a `TelegramInbound` collection with intent + outcome, for training and debugging.

## 7. Phase 5 — Learning loop (ongoing, 1 week to set up)

1. **Labels for free.** Home Wi-Fi join/leave = truth for home arrive/leave. Dwell at a place = truth for place events. Trip end = truth for ETA.
2. **Human labels.** `/galat` `/sahi` already exist; add inline buttons under every alert: `👍 Sahi` `👎 Galat`, and on 👎 ask one question (*"Wasn't coming home"* / *"Wrong time"* / *"Wrong person"*).
3. **Nightly job** (scheduler): recompute congestion factors, place centres/radii suggestions, routine priors, and an accuracy report from the day's rows.
4. **Weekly Telegram report**: false notices, missed events, ETA error, WhatsApp delivery rate vs. the §1 targets, plus one suggested setting change with a [Apply] button.
5. **Offline model (later).** Once ~500 labelled trips exist, train a small classifier (gradient-boosted trees) on `fix` + `trip` rows for "coming home" and destination; ship it as JSON weights evaluated in Node. Keep the rule engine as a safety net: the model can only suppress or delay a notice, never invent one, until it beats the rules for 4 straight weeks.

## 8. Phase 6 — Battery-smart polling

The phone reports even when away; that is fine but should be adaptive:
- **At a place / home, still:** one fix per 15 min + Wi-Fi/geofence wake-ups.
- **Moving away from home:** one per 5 min.
- **Heading home (confirmed) or near a place window:** one per 1 min, high accuracy.
- Server already returns `nextCheckSec`; drive it from the trip state machine (§2) instead of ad-hoc rules in `router/homeWhere.js:156`.

## 9. Observability & safety

- `/home/explain/:eventId` (owner only): every input fix, score and rule that led to a notice.
- Feature flags per phase in `HomeSettings` so any phase can be turned off from Settings without a deploy.
- Replay harness: run any day's `HomeTrainLog` through the engine locally and diff the notices — every change to `etaTick`/`geoTick` must pass a replay of the last 30 days with no new false notices.
- Privacy: coordinates stay server-side; exports for training use distances and bearings, not raw lat/lon, by default. 365-day TTL stays.

## 10. Rollout order & checklist

| # | Phase | Size | Ship when |
|---|---|---|---|
| 1 | False-alarm fixes + 23 Nov regression test | S | now |
| 2 | Dwell arrival, 150 m default, window grace + "Send anyway" | M | after 1 |
| 4 | WhatsApp receipts + Telegram confirmations | M | parallel with 2 |
| 7 | 👍/👎 buttons, nightly job, weekly report | M | after 2 |
| 3 | Destination-aware ETA + routines | L | after 2 weeks of labels |
| 8 | Adaptive polling | M | after 3 |
| 5 | Inbound Telegram log | S | any time |
| — | Trained model | L | ≥ 500 labelled trips |

Immediate settings change (no code): Office radius 50 → 150 m, arrive window end 09:55 → 10:15, `tgArrive`/`tgLeave` on.
