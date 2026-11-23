# The research behind place learning and tracking

Written 23 Nov 2026, after reading the papers below. This says what each paper actually contributed to Stashr, what Stashr did differently, and what could not be read.

## What kinds of papers the system needs
The feature is five separate problems, so five kinds of paper:

| Problem | Kind of paper | Used |
|---|---|---|
| Which places does a person keep going to? | **Significant-place discovery** from GPS / radio traces | Ashbrook & Starner; Lau et al.; PlaceSense |
| Is the phone at one of them right now, and when did it arrive or leave? | **Radio-fingerprint place recognition** and entrance / departure detection | PlaceSense (Kim et al.) |
| Where is this trip going? | **Destination and next-place prediction** | Ashbrook & Starner; Gambs et al.; Krumm & Horvitz |
| How often should the phone look, and with what? | **Energy-efficient location sensing** | Liu et al.; Zhuang et al.; Nawaz & Mascolo (energy figures) |
| How good is it? | An **evaluation method**, not a paper: leave one day out | (ours) |

## Papers read in full

**Kim, Hightower, Govindan, Estrin. "Discovering Semantically Meaningful Places from Pervasive RF-Beacons", UbiComp 2009 (PlaceSense).**
Entrance to a place is detected when scan windows stop containing *new* networks (stable depth 3, window 1 minute). Departure is when all *representative* networks (heard in at least 90 % of scans, `r_rep` = 0.9, the best value they found) disappear and new ones appear, with a tolerance of 3 windows so one bad window cannot end a stay. How *often* a network is heard (its response rate) predicts a place better than how loud it is. Precision 89 % and recall 92 %, against 82 % and 65 % for BeaconPrint.
*Used:* the Wi-Fi match weighs response rate over signal strength, with a double weight for networks heard in 90 % of a place's stays (`placeModel.scorePlace`); hysteresis and a poor-reading rule in the arrive / leave state machine; a new place's first reading is kept when a stay is confirmed, as their buffering does.
*Not used:* their scan-window stability test needs a Wi-Fi scan every few seconds. Stashr's phones report every few minutes, so entrance is two agreeing readings instead.

**Liu, Xia, Yang, Cao. "An Energy-Efficient Localization Strategy for Smartphones", Computer Science and Information Systems 8(4), 2011 (arXiv 1312.6833).**
The next location time is `t = (a_t - a_M) / v_e`: the distance the person may still travel (the accuracy needed minus the method's own error) divided by an exponentially weighted speed, and the method chosen is the one with the lowest energy per second of sleep it buys (`argmin E_M / t_M`).
*Used:* `utils/trackPlan.js`. *Ours:* the speed floors and ceilings per activity, the 1.3 safety margin, the network and GPS errors (150 m, 15 m) and the network fix energy (0.35 J, an estimate). A method that cannot sleep the 45 s minimum is not "accurate enough".

**Krumm, Horvitz. "Predestination: Inferring Destinations from Partial Trajectories", UbiComp 2006.**
`P(D = i | trip) = P(trip | D = i) P(D = i) / sum_j ...`. The prior comes from where the person has been (plus an "open world" allowance for somewhere new); the likelihood from *efficiency*, how much time the driver should have spent getting to the candidate divided by the time that really passed. Tested on 7,335 trips of 169 drivers.
*Used:* `utils/destModel.js`, the Bayes rule, an open-world share, and efficiency. *Ours:* efficiency is measured on the straight line from where the trip began (they used road-network travel times between 1 km cells, which Stashr does not have), the likelihood curve is chosen by hand, not fitted, and the open-world share is a constant.

**Ashbrook, Starner. "Using GPS to learn significant locations and predict movement across multiple users", Personal and Ubiquitous Computing 7(5), 2003.**
Places where GPS was lost or the person stayed 10 minutes are clustered with a k-means variant, and a Markov model over the locations predicts the next one. A second-order model raised a home-to-B prediction from 70 % to 81 %; they stopped at second order because data is sparse.
*Used:* the order 0 / 1 / 2 Markov model with back-off from the second order to the first to overall frequency (`destModel.prior`), split by part of the day. *Ours:* the back-off thresholds.

**Gambs, Killijian, Nunez del Prado Cortez. "Next Place Prediction using Mobility Markov Chains", MPM 2012.**
The n-MMC: the states are the last *n* places; learned from clustered points of interest and the transitions between them; 70 to 95 % next-place accuracy from n = 2 on three datasets.
*Used:* the same idea, scored honestly for Stashr by leaving each visit out (`destModel.accuracy`, shown on the Places card).

**Zhuang, Kim, Singh. "Improving Energy Efficiency of Location Sensing on Smartphones", MobiSys 2010.**
Four principles: *substitution* (choose GPS or the network by what works along the person's usual routes), *suppression* (no GPS while the accelerometer says still, with periodic verification so a false "still" cannot go on), *piggybacking* (share requests), *adaptation* (the interval is a function of the battery level). GPS use cut by up to 98 %, battery life up to 75 % longer.
*Used:* substitution as a per-place GPS quality (`accMedian`): at a place where GPS is usually poor the phone is not asked for it. Suppression and its verification as the 30-minute resting check. Piggybacking: place samples ride on reports the phone sends anyway. Adaptation: the wait grows steadily from 50 % battery to twice as long at 10 % (`trackPlan`).

**Lau et al. "Extracting Point of Interest and Classifying Environment for Low Sampling Crowd Sensing Smartphone Sensor Data", arXiv 1701.03379 (2017).**
Stay-point detection that stays valid at one fix every 5 minutes; the clustering radius `eps` comes from the GPS accuracy of the fixes (capped at 200 m); a stay is only valid if neither the time nor the distance jumps (a tunnel, where the GPS freezes, is travel).
*Used:* the stay radius is the larger of 60 m and twice the fixes' own doubt, capped at 250 m, which is the same principle.

**Nawaz, Mascolo. "Mining Users' Significant Driving Routes with Low-power Sensors", SenSys 2014.**
Read only for its measured energy figures (a duty-cycled GPS fix about 425 mW over about 8 s, so about 3.4 J), used for the GPS fix energy in `trackPlan`. Its subject, driving-route matching from gyroscope data, is not used.

## Papers found but NOT read
Only their abstracts were available (paywalled or empty pages), so nothing was taken from them:
- Kjaergaard et al., **EnTracked**, MobiSys 2009 (error-limited scheduling of GPS).
- Paek, Kim, Govindan, **RAPS**, MobiSys 2010 (rate-adaptive GPS, with GPS-unavailability learned from cell towers).
- Kim, Kim, Estrin, Srivastava, **SensLoc**, SenSys 2010 (place detection with Wi-Fi at low energy).
Liu et al. cite EnTracked's idea of estimating the next location time from speed; that is the part of it used here, through Liu et al.

## What the numbers are, and are not
- **Simulated, not real.** `tests/helpers/placeSim.js` simulates a month of one person (home, office, a market, tuition, a cafe visit, noisy GPS with outliers, patchy Wi-Fi, a drive past the market every Wednesday). Over 8 simulated months the model found all 4 places and 152 of 152 arrivals with no false arrival, and leaving one day out scored 100 % on both. A real family will score lower: real Wi-Fi, GPS and routines are messier than a simulation written by the people who wrote the model.
- **The arrival time error is optimistic.** In the simulation a report is sent at the moment a stay starts, so the measured error is about 0. In real use an arrival is detected at the first report after arriving, so it depends on how often the phone reports (a geofence wake makes that quick).
- **The next-place score** (on the simulated month: at least 70 %) is for a routine person; it will be lower for an irregular one.
- **The Wi-Fi part needs the app change.** Stashr Location 1.16 attaches the Wi-Fi list Android has already measured to each report when the server asks (`placeOn`). Until a phone has that version it sends GPS and the connected network only (plus the Wi-Fi list if room location is on). The version could not be compiled in the environment this was written in; its unit tests run in the release workflow before anything is published.

## What would test it properly
A week or two of the family's real data: the Places card shows the leave-one-day-out score. A wrong arrival or leave message is marked with `/galat` (right: `/sahi`) on Telegram, and `POST /home/training/labels` saves a ground-truth label ("I arrived at the office at 09:56"). Those labels are the training signal the simulation cannot give. See `docs/TRAINING_DATA.md`.
