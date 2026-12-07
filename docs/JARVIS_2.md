# Jarvis 2.0

Jarvis 2.0 upgrades the existing Jarvis. Nothing was rewritten: the AI Gateway, the Groq switch, the tools, the rules, the tablet
app and the memory store are the same, with the gaps below closed. The home tablet is the main Jarvis. The website's Jarvis page was
removed on 2026-12-07 (`/jarvis` redirects to Smart Home) and stays removed.

## What changed

### Voice on the tablet (hub-app 1.22.0)

- **The voice screen is back.** On 2026-12-07 the tablet's Jarvis was switched to a text-only "Quick Look" because it woke up from
  background speech. Jarvis 2.0 brings back the voice screen (talk mode, spoken answers, follow-ups) with a strict wake word. Quick
  Look is still there: the **Summaries** button opens it, and **Back to Jarvis** returns.
- **A strict "Hey Jarvis".** Only the on-device detector listens (openWakeWord's `hey_jarvis` model on ONNX Runtime). No sound leaves
  the tablet until it hears the wake word. Android's speech-recogniser loop is gone: it matched loose words from the TV ("travis",
  "stash"). `voice/WakeGate.kt` decides what counts as a wake:
  - **Strict** (default): 3 frames in a row at 0.60 or more, or one frame at 0.93 or more.
  - **Balanced**: 2 frames at 0.50, or one at 0.85.
  - **Relaxed**: 2 frames at 0.35, or one at 0.70. The old rule was 2 at 0.30 or one at 0.55.
  - One "Hey Jarvis" is one wake: there is a 3 s cooldown.
  - It never wakes while Jarvis speaks, or for 1.2 s afterwards.
  - It rests while the battery is under 15% and unplugged, and, if you choose, while the screen is off.
- **Stricter after a voice wake.** The command after a voice wake must pass the follow-up confidence rule
  (`TalkWords.accept`). Low-confidence speech (the TV) is treated as silence.
- **The wake word is taken off only when it is Jarvis's name.** The name must be a word of its own, within the first three words. So
  "tell papa the new jarvis update is ready" is not for Jarvis.
- **Dashboard** (long-press the J.A.R.V.I.S. title):
  - the "Hey Jarvis" switch (on by default; new key `wakeOn2`, because 1.21 saved the old one as off);
  - Wake sensitivity (Strict, then Balanced, then Relaxed);
  - "only while the screen is on".
- **Talking over Jarvis.** "Wait, no. Tell me the second point." makes Jarvis go quiet the moment "wait" is heard. It keeps
  listening to the end of the sentence and asks "Tell me the second point."
  - "Ruko" or "wait" alone pauses it; "continue" resumes.
  - "Bas" or "stop" stops it.
  - A sentence that does not start by interrupting is ignored: the TV, the room, Jarvis's own voice.
  - A false start resumes where it stopped.
  - Pausing before the whole answer had arrived no longer loses the rest of it.
  - The rules are in `TalkWords.barge` and `TalkWords.startsBarge`. The idea of requiring several words before an interruption
    counts comes from LiveKit Agents' `min_interruption_words` and Pipecat's `MinWordsInterruptionStrategy`.
- **Cancellation reaches the server.** When Jarvis is cut off, or a new question is asked, the tablet closes the old answer's request
  (`Api.TalkCall`). The server then stops the model and runs no tool for that turn.
- **No double actions.** A connection that drops after the answer has started is no longer re-sent to the backup server.

### The server

- **The global Groq switch** (AI Infrastructure → "Enable Groq API") now covers Jarvis's talk, research and screen agent
  (`utils/groqSwitch.js`). Off means no Groq call is attempted, and answers come from the in-house model.
- **Cancelled turns.** When the app goes away mid-answer, the model's request is aborted and no further tools or keys are tried. The
  turn is remembered as `… [interrupted]`.
  - A new question from the same app waits up to 1.5 s for the cut-off turn to be saved, so "tell me the second point" reads it.
- **Spoken answers.** For the tablet: 1–2 short sentences for simple things and 3–5 for explanations. No lists, markdown, emoji or
  model names, and it never says something was done unless a tool did it. Text answers (Telegram, typed) may use short lists.
- **Reply language:** English by default.
  - "Hinglish mein baat karo" makes it answer in the language you speak, with Hinglish always in English letters (never Devanagari).
  - "Answer in English" switches back.
- **Memory you approve.** "I'm learning Azure" makes Jarvis answer, then ask "Should I remember that you're learning Azure?".
  - "Yes" keeps it and "no" drops it. Nothing is used before you keep it.
  - Secrets (passwords, PINs, OTPs, card, account, Aadhaar or PAN numbers) are never suggested or kept.
  - Only the remembered facts that fit the question (and the newest) are sent to the model.
- **The same action twice.** A confirmed action repeated within a minute asks once more before running again.
- **Timing.** Every answer carries `timing` (first words, whole answer, and route: instant, local, cloud or research), without model
  names.
- **Errors from the live log (2026-12-01 to 12-07):**
  - "whatsapp web", "whatsapp web on chrome" and "station website" were sent to the Mac as app names and failed. Sites now open
    as pages, and an unknown site becomes a web search.
  - "play guzarish on macbook" failed when Spotify and Music were closed. It now opens a YouTube search on the Mac.
  - "pause" with no player open now says what is true.

### The website

- **The Jarvis switch is back.** The Jarvis page held the only on/off switch, so once it was removed, a Jarvis switched off (by
  voice, "Jarvis off", or on the page) could not be switched on again. On the live server it was off on 2026-12-07. While it is
  off, the tablet's wake word does not listen either. It is now on Smart Home → **What is switched on → Jarvis**
  (Turn on / Turn off, the same `PUT /home/jarvis/enabled`). The "switched off" answer says where it is.
- **The "Hey Jarvis" row tells the truth.** It read `voice.listening`, a field the tablet never sends, so it always said Off.
  It now shows what the tablet reports ("on", or why not: "resting (screen off)", "Jarvis is switched off", …).

## Not done, and limits

- **Jarvis is switched off on the live server.** Turn it on from Smart Home → What is switched on → Jarvis. Until then the tablet
  will not listen for "Hey Jarvis" or answer.

- **Not tested on the tablet itself.** This environment has no Android device or emulator acceleration. The wake word, talking over
  Jarvis and spoken answers are covered by unit tests of their rules (`WakeGateTest`, `TalkWordsTest`) and by the build. They still
  need a check on the real tablet. Tune the wake word over adb with `ShellWake` (see its header).
- **The tablet must be allowed to install updates.** The live tablet reported `updateWaiting` on 1.21.0 (build 100077, while 100101
  is out). That flag is set only when Android has not allowed "Install unknown apps" for Stashr Hub. Allow it, or 1.22.0 will not
  arrive.
- **Browsers.** A browser cannot keep listening for a wake word in the background without streaming audio to its speech service, so
  the website has no wake word.
- **WhatsApp sends from the tablet** timed out on 2026-12-07 ("Allow Display over other apps for Stashr Hub"). That is a tablet
  permission, not Jarvis.

## Tests

- `server/tests/jarvis2.test.js` and `server/tests/jarvis2Talk.test.js` (real HTTP, a fake in-house model, Groq caught at
  `fetch`).
- `hub-app/app/src/test/.../WakeGateTest.kt` and `TalkWordsTest.kt`.
