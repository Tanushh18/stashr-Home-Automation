# Jarvis: the plan to make it a real personal agent

Goal: one assistant on the home tablet (and everywhere Stashr runs). It hears "Hey Jarvis" from across the room and answers in under a second, in a calm human voice. Every answer comes from live data checked that moment, and it acts across the whole of Stashr: phones, home, money, servers, jobs and messages. When something needs attention, it tells you before you ask.

Ideas taken from open-source assistants and voice-agent engineering:

- **Jarvis projects:**
  - [PanPenek/JarvisAi](https://github.com/PanPenek/JarvisAi): wake word, then Whisper, then an LLM with tools, then Kokoro streaming speech.
  - [isair/jarvis](https://docsearch.algolia.com/mcp/docs/repo/isair/jarvis): local and private, with Home Assistant tools over MCP.
  - [MrSco/JarvisChatBot](https://github.com/MrSco/JarvisChatBot): listens for "hey jarvis" with openWakeWord.
- **Wake word:**
  - [openWakeWord's "hey jarvis" model](https://deepwiki.com/dscripka/openWakeWord/6.3-hey-jarvis-model).
  - [openwakeword-android-kt](https://github.com/Re-MENTIA/openwakeword-android-kt) runs it on Android with ONNX Runtime.
  - Home Assistant's [on-device wake words](https://www.home-assistant.io/voice_control/about_wake_word).
- **Latency, turn-taking and barge-in:**
  - [Picovoice](https://picovoice.ai/guide/voice-agents/voice-ux-latency-turn-taking/)
  - [ElevenLabs](https://elevenlabs.io/blog/voice-agent-latency-optimization)
  - [Deepgram](https://deepgram.com/learn/voice-agent-architecture-stt-llm-tts-pipeline-design)
  - [streaming speech chunking](https://mintlify.com/Bijit-Mondal/VoiceAgent/concepts/streaming-speech)

  The common targets: a total voice-to-voice time of 500–800 ms feels good, and people notice lag at about 800 ms. Speak in clause-sized chunks while the answer is still being written. When the user talks over the assistant, stop the speech and the answer and go back to listening.

## 1. How a question flows (target: first word in under 1 s)

1. **Wake.** "Hey Jarvis" is heard on the tablet → the Jarvis screen opens in talk mode. *(Done, 1.15.6: Android's recognizer in a loop. Next: openWakeWord's `hey_jarvis` ONNX model on the device. It listens all the time, beeps less, uses less battery and doesn't stop and restart the recognizer.)*
2. **Hear.** On-device recognition in English that ends the question after about 0.7 s of silence. *(Done)*
3. **Decide.** Clear questions are routed by their words, with no model involved, so the answer is instant and the same every time. *(Done)* These cover:
   - servers, ping, where someone is, together, money, bills, reminders, automations, overall view
   - TV and music
   - WhatsApp, LinkedIn and weather

   Everything else goes to the agent: the in-house Qwen model or Groq, with native tool calls.
4. **Check live.** Answers come from what is true now. *(Done: `utils/jarvisLive.js`)*
   - **Servers:** every Stashr server's `/health`, the Oracle CPU and memory, and every website. Output looks like "7 of 7 answered OK" plus whatever is down or slow.
   - **Ping:** checks one server or site by name or address and gives the status code and time.
   - **Phones:** each phone gets a wake-up push, Jarvis waits up to 12 s for a fresh location, and then names the area ("Sector 9"). It also says whether two people are together.
   - **Money this month:** spent, money in and money out. Bills and deadlines are included.
   - **Automations:** place arrive/leave messages (such as reaching the office), schedules, scenes and place reminders.
   - **Overall view:** bills, money, reminders, servers, phones and jobs in a few sentences.
5. **Speak.** Each sentence (the first one at its first comma) has its audio made on the server while the one before is still playing. *(Done)*
   - Text is said the way a person says it: 12 PM, 7 of 7, 12,000 rupees, 29 November, "x plus y". Symbols and underscores are never read out. *(Done)*
   - Voice: British male (Ryan) for a butler-like Jarvis, or George when the answer is private. *(Done.)* Jarvis can't copy a film actor's own voice: that would clone a real person without consent. The owner's own voice (Piper) is ready once enough clips are recorded.
6. **Interrupt.** Talking while Jarvis speaks stops it and takes the new question. Its own echo is ignored. *(Done.)* Next: turn on Android's AcousticEchoCanceler and a voice-activity detector, so interruptions work even with loud audio.

### Next, for speed
- A short spoken acknowledgement for checks that take more than about 1 s ("Checking the servers…" or "Locating Parveen…") while the check runs, so nobody sits through silence.
- Checks run in parallel, with tight timeouts (6 s per site). The site list is kept for 10 minutes and refreshed in the background, so only the very first question after a restart waits. *(Done)*
- Keep the in-house model loaded at all times (keep_alive −1, warmed at start). *(Done)*
- Measure each step on every turn (heard → decided → first audio) and show it on the Jarvis page.

## 2. The tablet screen

*(Done, 1.15.6)* A robotic heads-up look:
- **Background:** dark grid, a slow scan line and corner brackets.
- **Reactor core:**
  - rotating tick rings, heavy arcs, a dashed ring and a hexagon
  - a ring of voice bars that follows your voice while listening and pulses while it speaks
  - colours: cyan when idle, teal while listening, amber while thinking
- **Header:** J.A.R.V.I.S., with the time and date.
- **Messages:** each line is a squared panel marked YOU or JARVIS.
- **Controls:** outlined uppercase buttons and quick ideas in English.

Next:
- **Live side panels:** small HUD tiles that update every few seconds:
  - servers up (7/7), Oracle CPU/memory
  - family map dots and battery
  - money this month (ring chart), bills due
  - weather, next reminder
- **Answer cards:** a location answer shows a small map with the area name; a money answer shows a bar of in and out; a servers answer shows a grid of green and red.
- **Idle mode:** after a minute the screen dims to a clock, the core and a one-line status ("All systems normal"). "Hey Jarvis" brings it back.

## 3. Proactive Jarvis (it speaks first)

Spoken on the tablet, at most a few times a day, and only when it matters:
- a server or website goes down, or the Oracle machine runs hot
- a bill is due tomorrow, or a deadline is near
- a family member reaches or leaves a known place (matching the existing place automations)
- a phone battery is below 15% while away from home
- morning briefing at a set time, and a short evening summary
- quiet hours at night: messages wait until morning

## 4. A real agent

- **Plans with several steps:** "When papa reaches office, tell mummy and switch off the TV" becomes a place automation, a WhatsApp message and a TV command. It is saved as one rule after you say "yes".
- **Memory:** remembered facts *(done)* plus a short history of recent turns, so follow-ups work ("and mummy?").
- **Safety:** anything that sends, calls, locks, pays or changes settings asks "yes?" first *(done)*. Phones are used only if they are ticked in Jarvis → Phones.
- **One catalog of tools:** every Stashr function is one entry in `utils/jarvisActions.js`, about 85 actions *(done)*. New functions are added there and become voice commands at once.
- **Brains:**
  - clear questions are answered by rules
  - the in-house model (trained nightly on the server and in a monthly round on Colab) handles the rest
  - Groq handles what the in-house model gets wrong
  - the brain mode is set on the Jarvis page *(done)*

## 5. The model

- Nightly small training on the server, and a monthly big round on Colab (due date on the Jarvis page). It always continues the same model and never deletes one.
- Colab rounds save every 200 lessons to Google Drive and resume after a disconnect (`ml/jarvis/colab_resume.py`).
- Test set: 410 held-back questions. Run 2 scores 35.1%. The rules route most everyday questions, so the model's score matters mainly for open-ended ones.

## 6. Status

| Area | Status |
|---|---|
| "Hey Jarvis" opens talk mode | Done (Hub 1.15.6) |
| On-device openWakeWord with echo cancel and noise suppression | Built (Hub 1.16.0, not released) |
| Robotic HUD screen, live tiles, idle dimming | HUD done (1.15.6); tiles and idle built (1.16.0) |
| English replies, British voice | Done |
| Live servers, ping, Oracle load | Done |
| Live phone location with area name, together | Done (phones must be ticked in Jarvis → Phones) |
| Money in/out, bills, automations, overall view | Done |
| Spoken "Checking…" while live checks run | Done |
| Human speech of numbers, times, symbols | Done (the Hub's copy ships in 1.16.0) |
| Proactive alerts and morning briefing on the tablet | Done (settings on the Jarvis page) |
| Mac control by voice (Mac agent, instant) | Done; the agent is installed on the MacBook Air |
| Rules made by talking ("when Papa reaches Office, …") | Done |
| Speed of every turn on the Jarvis page | Done |
| Answer cards (map, chart) | Next |
| Opens apps on the device you talk to ("open YouTube" on the tablet opens it there; from the website or Telegram, on the Mac; "on my Mac" / "on the tablet" picks) | Done (Hub 1.19.0) |
| Hears the first time: the wake detector lets go of the microphone before listening starts, a beep says "speak now", Google's instant "no match" is retried, 0.9 s pause ends a question | Done (Hub 1.19.0) |
| Voice and text together: each sentence appears as it is spoken; the first sentence streams through ExoPlayer (starts after ~150 ms of audio) | Done (Hub 1.19.0) |
| Tablet PIN on the Jarvis home screen: people enter it, automations never do (WhatsApp, LinkedIn, Naukri, server commands, voice) | Done (Hub 1.19.0) |
| Groq models: gpt-oss-120b, then qwen3.8-27b, then gpt-oss-20b (Llama 3.x retired by Groq) | Done |
| "Hey Jarvis" that hears Indian English: openWakeWord fires on one frame ≥ 0.55 or two ≥ 0.30 (the old 0.42 × 2 missed an Indian voice at 0.30); smooth gain instead of a per-80 ms jump; no platform noise suppressor or AGC on the wake mic; reopens a failed or silenced mic; a 20 s watchdog restarts a stopped detector; buffers cleared on every start | Done (Hub 1.20.0) |
| Tablet PIN switch: Off / On / Auto. Auto locks while the chosen phone (default "A38") is away from home and opens when it is back (the minute report carries every phone's home/away state). "PIN off / auto lock on / lock the tablet" by voice (off only while unlocked) | Done (Hub 1.20.0) |
| Floating Jarvis over every app (accessibility overlay, no extra permission): tap it or say "Hey Jarvis" in any app. Quick on-device commands: next / previous / pause / volume, "play bhakti songs" (YouTube Music, or YouTube when in front), open an app, "open Mukta's chat", "send hello to Papa" (asks before sending), type, search, back / home / scroll. Anything else: the server model reads the screen and taps / types / scrolls, up to 8 steps (`utils/screenAgent.js`; chat apps stay on the in-house model unless cloud for private data is allowed) | Done (Hub 1.20.0) |
| Mac "do anything": commands the fixed list doesn't cover become safe steps (open app or link, search, shortcuts, typing by paste, media keys for YouTube in the browser, menu items, WhatsApp desktop chat / send with a "yes" first). Never shell commands | Done (Mac agent) |
