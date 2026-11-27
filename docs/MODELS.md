# Stashr's learned models: what they do, when they train, how to see whether they work

Everything below runs on the Stashr server. Nothing is sent to a third party except the place-name lookup (see "Place names").

## The models

| Model | Where | What it does | Needs before it is "learned" | Used for |
|---|---|---|---|---|
| Place model | `utils/placeModel.js`, `placeLearn.js` | Finds the places each phone keeps going to, from GPS and the Wi-Fi around. Recognises a place with a confidence. | A stay of 5 minutes or more; a place needs 3 stays on 2 different days; recognised at 60% or more | "Reached / left" alerts, place names, the battery plan, the places page |
| Routines | `utils/placeRoutine.js` | For each phone and place: usual arrive time, usual leave time, stay length, weekdays and weekends apart | 3 days of visits of that kind to report; 5 to rely on | The places page, `/myplaces`, longer sleep for a resting phone |
| Destination model | `utils/destModel.js` | Where a trip is going, from where it began and where the person usually goes next | Visits between places | Stops a false "coming home" when someone drives toward a different place |
| ETA model | `utils/etaModel.js` | Time until someone is home, by road, with a congestion factor learned from finished trips | Starts at 1.2, adjusts from finished trips | "Coming home in 12 minutes" |
| Battery plan | `utils/trackPlan.js` | How long each phone may sleep before the next location check | Uses the place model and the routines | Fewer location checks, less battery |
| Daily model | `utils/dailyModel.js` | One row per day (movement, home events, TV, internet…), compared with your usual day | 4 days; weekdays and weekends learned apart | "Today is unusual" notes, `/usual` |
| Habits | `utils/homeHabits.js` | Each person's usual time to leave and to get home | 5 days that agree on at least 60% of the days | "Papa is late today" |
| Room model | `utils/roomModel.js` | Which room a phone is in, from Wi-Fi and Bluetooth strength | You teach it by tapping "main yahan hoon" in a room | Room-level location |

## When they train

- **Every night at 03:00 (local time):** the place model trains again on the last 120 days of saved samples and grades itself by leaving one day out. In the same run, routines are recomputed and places with no name get one. The 03:00 run is quiet.
- **Every morning at 08:00:** one Telegram report, only when something changed: new places, names found, routines that became firm or moved, how accuracy moved, and the "is it really working?" block. `/insights` shows the last one any time.
- **Just after midnight:** the daily model closes the day. At 21:00 one note goes out if something was unusual.

## How to see whether they work

- **`/models` on Telegram** (and the "What Stashr has learned" panel on the website's Places page): each model, ready or still learning, how much data it has, how good it is.
- **"Is it really working?"** (in `/models`, `/insights`, the morning report and the website): what each model's answers decided in the last 7 days. These are counted where the decisions are made (`utils/modelUse.js`):
  - the place model recognised N arrivals and departures;
  - your own place automations (a circle you set, with a WhatsApp message or a scene) fired N times, and the place model, working it out on its own, agreed on M of them;
  - the battery plan told resting phones to sleep N times, N of them longer because of a routine (and about how many location checks that saved, an estimate);
  - the destination model confirmed or stopped N trips that looked like "heading home";
  - the ETA model worked out N arrival times; habits sent N "late today" reminders.

Note: a place automation you set by hand (for example "Reached Office → WhatsApp to the group") runs on its own circle, not on the learned model. The model does not drive it. It is measured against it (the "agreed" count above), which is how you see whether the model would have said the same.

## Place names

Free by default, no key and no account: **OpenStreetMap**. Overpass finds the nearest named shop, office, school or similar within 60 m; Nominatim gives the short address. Each place is looked up once, a few a night, a second apart. A name you gave is never replaced.

Settings (server environment):

- `PLACE_NAMES=off` stops all lookups (used by the tests).
- `GOOGLE_MAPS_API_KEY=…` is optional. When set, Google's Places and Geocoding answers come first and OpenStreetMap is the fallback. Google needs a billing account, so it is off unless you add a key.

## Phone side (Stashr Location 1.18)

- With no internet, every GPS fix is kept (up to 300) with its real time and all of them go up when a connection returns, so the server can say when someone left home.
- Offline checks are cheap: GPS only, once; a free fix from another app is used when young; the gap grows when the phone stands still, when the battery is low, or in battery saver; GPS is not woken at 10% or less.
- A phone resting at a place whose routine says the person stays may sleep up to an hour when the server says so. Real movement still wakes it at once (the place's geofence and the motion sensor).

## The switch: "Let the models decide" (Stashr Home → Places)

Off by default. **Off:** every rule you set runs exactly as it always did. The models keep learning and only write down what they *would* have done ("shadow" rows in the training log, and counts in `/models` and on the Places page). **On:** the same decisions are carried out. Turn it on after about 25 days of data (the page shows the days).

What it controls:

| Feature | Off | On |
|---|---|---|
| Place reminders (`/yaad Mukta Home dudh lana`, or the Places page) | noted | sent on Telegram once, when the place model sees the person reach or leave that place |
| Scene before arrival (pick a scene and minutes on the Places page) | noted | the scene runs when someone is about that many minutes from home |
| Your own place rules (circles with a WhatsApp message) | noted when the model and the circle disagree | the circle follows the place model's steadier in/out (it needs two readings to leave and ignores poor fixes); your message, time window and Telegram options are unchanged |
| "Later than usual" note (`utils/modelActions.js`, `lateCheck`) | noted | Telegram note, once a day per person, e.g. "Mukta aam taur par 15:00 tak ghar aa jaate hain, abhi tak nahi aaye" (only for firm routines, arrival between 10:00 and 22:00) |

API: `GET/PUT /home/models/mode`, `PUT /home/models/prep`, `GET/POST/DELETE /home/place-reminders`.
