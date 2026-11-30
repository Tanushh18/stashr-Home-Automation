# Jarvis upgrade: natural, fast, reads smartly, controls every device

What changed in round 4 (Hub 1.18.0, Stashr Location 1.21.0, server, website, Mac agent), why, and how to set it up.
Ideas taken from [OpenJarvis](https://github.com/open-jarvis/OpenJarvis): the complexity router
(`learning/routing/complexity.py`) for token budgets, the agent loop guard, silence detection (`speech/voice_io.py`), and the
digest idea for summaries. Jarvis still runs inside the Stashr server (no second Python stack), as decided in `JARVIS_PLAN.md`.

## 1. The problems that were found

| Problem | Cause | Fix |
|---|---|---|
| The tablet's microphone stayed on | The talk mode reset its "quiet listens" counter on any sound, so the TV or people talking kept it open; the barge-in recogniser stopped Jarvis for any voice; where the wake-word detector could not start, Android's recogniser looped forever (and beeped) | One follow-up listen after an answer, then the microphone closes; low-confidence talk counts as silence; while Jarvis speaks only control words and "Jarvis, …" count; the recogniser loop is off unless switched on; the wake word rests while the screen is off; "MIC ON / WAKE WORD ONLY / MIC OFF" is always shown |
| Hinglish misheard | The tablet listened with the offline **English (US)** pack first, which turns Hindi words into English ones | Online **English (India)** with Hindi as an extra language first; offline only for 3 minutes after a network error; the recogniser's other guesses are sent and the rules try them; common slips are fixed on the server (`fixHeard`) |
| Slow | Up to 6-8 database reads before the model (settings 4×, all devices 2×, memory 2×); general questions like "explain …" or "how to …" went to live web research; every question carried the full tool list; a stuck Groq key waited 25 s; one network error went straight to the slow in-house model | Settings, phones and memory read once and in parallel; research only for travel/news/prices/scores; small talk answered instantly; chat questions sent with no tools and a short budget; a key that has not answered in 6 s is left for the next; one more Groq model is tried before the in-house model |
| Robotic answers / `DATA: {…}` spoken | A Stashr read action's "data for the model" flag was dropped, so its raw JSON could be the answer | The flag is kept: the model reads the data and answers in words; filler ("Certainly!", "Let me know if…") is removed; the persona asks for 1-2 natural sentences |

## 2. How a sentence flows now

```
tablet / website / Telegram ─► runSentence (settings read once; timeline + devices + settings in parallel)
   └─► Jarvis think():
        0. fixHeard (speech slips)            ── "bhajao" → bajao, "kaha hai" → kahan hai
        1. yes / no to a waiting question
        2. Smart reading: "read full details" / "continue"
        3. small talk (instant, varied)
        4. instant rules (intentOf) → the recogniser's other guesses → a follow-up of the last instant answer → learned rules
        5. "send it to me / to my phone" (deliver)
        6. live research (travel, news, prices, scores): short spoken answer + DETAILS kept
        7. the agent: tierOf() → chat (no tools, 220 tokens) / tools (400) / complex (900); tools of one round in parallel
   ◄── streamed text, then the "done" line (+ `show` a picture, + `local` an action the tablet runs itself)
```

## 3. New things Jarvis can do

| Say | What happens |
|---|---|
| "What notifications do I have?", "anything new?" | One ranked summary: phone notifications (if shared), home alerts (motion, low battery away, arrivals), bills due, today's reminders, servers down |
| "Koi naya mail aaya?", "mere naye mails" | Mails ranked (deadlines, money, security, family first), promotions pushed down; the summary is made on the server, no model sees the mail |
| "Read full details", "poora padho", "tell me more" / "continue", "aage" | Reads everything that was summarised, about 40 seconds at a time |
| "Read example.com/article" | The page fetched (public https only), summarised in 2-3 sentences; full text kept |
| Research questions | 2-3 spoken sentences; "full details" reads the rest |
| "Open Chrome and search for Azure tutorials", "mac pe X search karo" | A Google (or YouTube) search in that browser on the Mac |
| "Show my laptop screen" | The Mac sends a picture of its screen; the tablet shows it full screen, the website under the chat |
| "Play some music on my laptop" | Opens Spotify (or Music) if nothing is playing, and plays |
| "Pause music on my tablet", "tablet ki awaaz kam karo" | Asked on the tablet: done there at once; asked elsewhere: sent to the tablet |
| "Send this to my phone" | Jarvis's last answer as a notice on your own phone (Stashr Location) |
| "Which devices are online?" | Tablet, TV, Mac, laptop tab and phones with battery |
| "Aur mummy?", "and tomorrow?", "aur Mumbai?" | Reuses the last instant answer for someone or somewhere else |
| "Ruko" / "pause", "stop" / "bas", "continue" while Jarvis talks | Pause keeps the rest of the answer; continue (or a tap on the core) says it |

## 4. Security and control

- **Permissions** (website → Jarvis → Devices & permissions): Mac, tablet, TV, phones, sending messages, mail, notifications, web.
  A switched-off one is never touched; Jarvis says how to turn it back on.
- **Activity log**: every action (not questions) with where it came from (tablet / website), whether you said yes, and whether
  it worked. Kept 60 days (`models/jarvisAction.js`, `GET /home/jarvis/activity`).
- **Confirmations** stay as they were: messages, calls, locks, reminders, Mac sleep / empty trash, switching senders, rules.
- **Pairing**: tablet, TV and phones use pairing codes and hashed device tokens; the Mac its own token (hash only stored). The Mac
  can now be **unpaired** from the website (`DELETE /home/mac/pair`), which stops its token at once.
- **Phone notifications** are opt-in on each phone (two switches on that phone), app + title + a short line only, codes and card
  numbers removed on the phone *and* on the server, ongoing/system/lock-screen-private ones never sent, kept 24 h.
- **Reading pages**: https only, every hop's DNS checked so a page can never reach the home network, a Stashr server or cloud
  metadata (`jarvisReading.safeFetch`). One-time codes are never read out loud anywhere.
- **The Mac's screen** picture is kept in memory 10 minutes, served only to the signed-in owner and the owner's tablet.

## 5. Setup

1. **Server**: deploy as usual; nothing new to configure. Optional: `JARVIS_FIRST_BYTE_MS` (default 6000).
2. **Tablet**: install Stashr Hub **1.18.0** (built by CI when this reaches `main`). Dashboard (long-press the J.A.R.V.I.S.
   title) → Quick switches: "“Hey Jarvis” only while the screen is on" (on by default) and the fallback listening switch (off).
3. **Phones**: Stashr Location **1.21.0** → "Share notifications with Jarvis" → allow Notification access when Android asks.
4. **Mac**: copy the new agent over the installed one and restart it (the key stays the same), from the Stashr folder:
   `cp mac-agent/stashr-mac.js ~/Library/Application\ Support/Stashr/ && launchctl kickstart -k gui/$(id -u)/com.stashr.mac`.
   For "show my laptop screen", allow Screen Recording for `node` in System Settings → Privacy & Security.
5. **Website**: Jarvis → Devices & permissions shows every device, the permissions and the activity log.

## 6. Limits that remain

- Phone notifications need the Stashr Location app on that phone and the person's own consent (Android's Notification access).
- The website still uses the browser's recogniser; its barge-in is by loudness (made stricter: 600 ms, 6× the room), not by words.
- "Play this song on my tablet" means a search; Jarvis does not know which song is playing on another device.
- The Hub and Stashr Location changes compile and pass their unit tests here, but were not run on a real tablet or phone in this
  round; check the microphone, the pause/continue words and Notification access on the devices once after installing.
- Replies stay in English (the owner's choice, made for the British voice); Hindi and Hinglish are understood, not spoken.
