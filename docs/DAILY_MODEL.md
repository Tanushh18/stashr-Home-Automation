# Daily model and "where is each phone"

One small model for the whole day, not only the smart home. Code: `server/utils/dailyModel.js` (the maths, pure),
`server/utils/dailyModelStore.js` (database side), `server/utils/phoneNow.js` (a phone in words), `server/router/homeDaily.js`.

## What it learns from
One row of plain numbers per day (`daily_stats`, kept 400 days, counts and totals only, no coordinates and no amounts):

| Metric | From |
| --- | --- |
| `phone|<person>|km, awayMin, driveMin, walkMin, stillMin, reports, silentMaxMin` | the phones' location reports (`PlaceSample`) |
| `home|arrivals, leaves, events, camera, newDevices` | the Home timeline |
| `tv|minutes` | TV usage |
| `net|downMbps` | the tablet's speed tests |
| `telegram|total, failed` | the notification history |
| `money|tx` | how many money entries (the amounts are encrypted and are never opened) |

`silentMaxMin` is the longest stretch with no report between 06:00 and 22:00, so a phone that is quiet while its owner sleeps is not news.
A day Stashr kept nothing for is left out, never stored as zeros.

## How it works
* A baseline per metric from the finished days: median and spread (MAD), weekday and weekend apart, trusted after 4 days.
* "Today so far" is compared with the usual. Three spreads away is unusual. During the day "less than usual" is not reported for totals.
* Accuracy: every past day is predicted from only the days before it and compared with "same as yesterday" (`accuracy.beatsNaive`).
  With fewer than 5 finished days nothing is claimed.

## Where to see it
* `GET /home/phones-now` — each phone: place (Home, a learned place such as Office, or "x km from home"), what it is doing, battery,
  how old the position is, and how long the phone has been quiet.
* `GET /home/daily-model` — the phones, today's numbers, what is unusual, and the accuracy. `POST /home/daily-model/train` re-reads the days.
* Telegram: `/phones` (where each phone is) and `/usual` (today against your usual days). At 21:00 one short note goes out if something is unusual.
