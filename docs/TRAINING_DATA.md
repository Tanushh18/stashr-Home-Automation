# Training data

Everything Stashr keeps about where the family's phones go and what is on the home network, so a detailed model can be trained after a week or a month.

## What is saved, automatically
Each Stashr Location phone reports its position (and, from Location 1.16, the Wi-Fi networks nearby that Android has already measured). The server keeps it as it comes:

| Type | What | Kept | Where |
|---|---|---|---|
| `samples` | every position (lat, lon, accuracy, speed, activity), the connected network and the Wi-Fi heard (id hashed, signal in dBm) | 120 days | `place_samples` |
| `lan` | which devices were up on the home Wi-Fi, over time (ids hashed) | 120 days | `lansnapshots` |
| `train` | every fix with what Stashr decided, each arrival / leave / ETA decision with its evidence, ETA trips, Telegram feedback and labels | 365 days | `hometrainlogs` |
| `events` | the Home timeline (arrived, left, device joined...) | 60 days | `homeevents` |
| `places` | the learned places, their Wi-Fi fingerprints and how well each scores | until replaced | `learned_places` |

Wi-Fi network names are never kept. Network ids are hashed with a key of the household, so the same network has the same id every time but cannot be read back. Nothing is sent anywhere else.

To stop collecting, switch off **Learn places** on the Smart home page (Insights tab). To delete everything, **Delete collected data** on the same card.

## Getting it out
All of these need your sign-in (a Bearer token or the website session):

```bash
# what is kept and over what time
curl -H "Authorization: Bearer $TOKEN" https://<server>/home/training/stats

# everything, as newline-separated JSON (a "meta" line first, then one row per line)
curl -H "Authorization: Bearer $TOKEN" https://<server>/home/training/export > stashr-my-data.ndjson

# narrower: only some types, only a time range (ms since 1970, or an ISO date)
curl -H "Authorization: Bearer $TOKEN" "https://<server>/home/training/export?types=samples,lan&since=2026-11-23"
```

The website's **Places Stashr learned** card has a **Download all my data** button doing the same. Rows are streamed, so a month does not have to fit in memory; at most 250,000 rows per type are returned (use `since` / `until` to page).

Each row has `t` (its type) and `at` (ms since 1970, UTC). Derive the weekday and the hour from `at` in the household's time zone (default Asia/Kolkata); they are not stored.

## Telling the model what is true
A label is a ground truth no sensor can give. Post it, and it is stored with the `train` rows:

```bash
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"kind":"arrive","at":1795415760000,"name":"Office","note":"reached the gate"}' \
  https://<server>/home/training/labels
```
`kind` is `arrive`, `leave`, `visit` (with `until`), `wrong` or `right`; `at` is when it happened; `lat` / `lon` and `placeId` are optional. On Telegram, `/galat` and `/sahi` mark the last alert (including a learned place's arrival or leave) as wrong or right and save that too.

## Sharing with an administrator (off by default)
This is meant for one household, where all of the above is your own data. If an administrator ever wants to pool several accounts to train one model, an account can switch on `PUT /home/training/share {"enabled": true}`; then `GET /api/server-manager/training-export` (administrators only) includes it **de-identified**: the account id is a salted hash, coordinates become metres east and north of that account's home, place names are reduced to a generic kind, and device and person names, free text, addresses and Wi-Fi hardware ids are dropped. Accounts that did not switch it on are never included.
