# Jarvis plan: the best personal assistant inside Stashr, within the free limits

Goal: one assistant you **talk to like ChatGPT voice mode**, that answers **anything**, knows **your home, phones, laptop, tablet,
mail, SMS, money, reminders and job applications**, speaks in **your own voice**, and controls music, YouTube and the TV.
It is built from the ideas and parts of [OpenJarvis](https://github.com/open-jarvis/OpenJarvis) (Stanford, Apache 2.0), sized
for what we actually have.

---

## 1. The limits we design for

| Resource | What we have | Notes |
|---|---|---|
| Oracle VM | **4 ARM cores, 24 GB** (Always Free) | Running 6 cores now on Free Trial credit. After the trial, Oracle limits the account to 4 cores / 24 GB, so the plan **must work on 4**. Set it back to 4 before the trial ends. No GPU. |
| Disk | 45 GB (11 used) | Models plus voice files fit easily. |
| Cloud AI | **3 Groq keys** (free), rotation plus failover already built | Big models, very fast. Free limits per key are roughly tens of requests a minute and around a thousand a day (check the Groq console). 3 keys = about 3x that. |
| Local models on the VM | `stashr-jarvis` (Qwen2.5 1.5B), `stashr-qwen` (0.5B, LinkedIn) | Already installed. No new downloads in phase 1. |
| Devices | Hub tablet, laptop (website), family phones (Stashr Android / Stashr Location) | Already connected to the server. |

**Rule that follows from this:** the VM's CPU is far too slow to be the main brain for natural conversation, and Groq is free
and about 100x faster. So:

- **Groq = the voice and the thinking** (talking, answering anything, planning tool calls).
- **Local model on the VM = the private and offline helper:** quick intent routing, reading private data (mail/SMS) without
  sending it out, a fallback when Groq is limited or down, plus the nightly LinkedIn training.

---

## 2. Architecture

```
 Tablet (Hub app) ─┐                         ┌─> Groq (gpt-oss-120b / llama-3.3-70b)   answers + tool planning
 Laptop (website) ─┼─ mic audio / text ─> Stashr server (Node, VM) ─┤
 Phones (Stashr)  ─┘   <─ streamed text + voice ─  Jarvis agent     ├─> Ollama on VM: stashr-jarvis 1.5B          private / fallback
                                              │                     ├─> Piper (your voice) / Kokoro               text -> speech
                                              │                     ├─> Whisper (Groq) / faster-whisper (VM)      speech -> text
                                              │                     └─> Tools: phones, home, data, web, mail, SMS, music...
                                              └─> MongoDB: conversations, memory, logs
```

**Decision: keep Jarvis inside the Stashr Node server, and borrow from OpenJarvis instead of running its whole Python stack.**
Stashr already owns the database, the phones, the tablet, Firebase and the Telegram bot. A second full agent server would
double the work and the RAM and could clash with WhatsApp sending and LinkedIn applying. What we take from OpenJarvis:

| OpenJarvis part | How we use it |
|---|---|
| `agents/native_react.py`, `orchestrator.py` | The tool-calling loop (already followed). Upgrade to multi-step: up to 3 tool calls per question. |
| `memory/` (extractor, store) | Long-term memory: after each conversation, extract facts about you ("Tanush's office is in Gurgaon", "papa leaves at 9") into Mongo; the top matches go into every prompt. |
| `agents/morning_digest.py` | Morning brief: weather, reminders, bills, mail, SMS, job applications, family locations, spoken at a set time on the tablet. |
| `agents/deep_research.py`, `tools/web_search.py` | "Research X": several web searches, a summary with sources. |
| `connectors/gmail.py`, `gcalendar.py`, `weather.py`, `news_rss.py` | The same data sources, written in Node against the same APIs (Gmail and Calendar through one Google OAuth, Open-Meteo weather, RSS news). |
| `speech/faster_whisper.py`, `kokoro_tts.py` | The offline speech fallbacks, run as small Python helpers on the VM. |
| `security/` + tool approval | Risky actions (send a message, lock a phone, send mail) wait for your "yes". Already in place; keep it. |
| `learning/`, `traces/` | Every turn is logged; corrections you make become training examples for the nightly run. |

---

## 3. CPU and memory budget (4 cores / 24 GB)

| Job | Cores | RAM | When |
|---|---|---|---|
| Stashr server (Node) + WhatsApp/LinkedIn dispatch | 1 | 0.5 GB | always |
| Ollama `stashr-jarvis` 1.5B (kept loaded, 2 threads) | 2 when busy | 1.5 GB | daytime, on demand |
| Piper TTS (your voice) | 1 per sentence, short bursts | 0.2 GB | when speaking |
| faster-whisper `small` int8 (only if Groq STT fails) | 2 | 1 GB | rarely |
| Kokoro TTS (fallback voice) | 1 | 0.5 GB | rarely |
| Nightly Qwen training (LinkedIn) | 3 | 8 to 10 GB | 03:00 to about 05:30 IST |

Total in the daytime is about 4 GB, leaving a lot of RAM free. **Optional later:** add Qwen2.5-7B (4-bit, about 5 GB) as a
smarter offline brain. On 4 ARM cores it gives about 3 to 5 words a second: fine for background tasks (mail summaries,
digest), too slow for talking. Only worth doing if Groq limits become a problem.

---

## 4. Phases

Each phase ends in something you can use. Testing follows the fast rule: server tests plus one batched device check per phase,
no one-by-one rebuild loops.

### Phase 1: Brain upgrade (Groq first, memory, any question)
- Model router in `jarvis.js`: Groq for every conversational turn and tool planning, rotating over the 3 keys, falling back to
  `stashr-jarvis` on the VM. Private data (mail and SMS bodies) are summarised by the local model unless you allow cloud.
- Real chat: conversation history (last 10 turns), a personality prompt (Jarvis knows you, answers in Hinglish or English like
  you speak), and no more one-line limit when you ask something big.
- Multi-step tools: "Where is papa and is it raining there?" calls two tools, then answers.
- Web answers: `web_search` (Google CSE if the key is set; otherwise DuckDuckGo HTML) plus page reading for fresh facts.
- Long-term memory (OpenJarvis memory design) in Mongo with "what do you remember about me" and "forget that".
- **Done when:** 50 mixed test questions (general knowledge, Hinglish, home, phones, money, follow-ups) pass in one script,
  first words in under 1.5 s on Groq.

### Phase 2: Talk mode like ChatGPT voice
- Website and tablet: one big talk button; **hands-free loop** with voice-activity detection (silence ends your turn).
- Speech to text: Groq Whisper (`whisper-large-v3-turbo`, fast, free); faster-whisper on the VM as the fallback.
- **Streaming:** the reply is spoken sentence by sentence while the rest is still being written (first audio target under 2 s).
- **Barge-in:** start talking and Jarvis stops speaking and listens.
- Wake word on the tablet ("Hey Jarvis") through Android's on-device recognizer, only while the Jarvis screen is open (battery).
- **Done when:** a 5-minute back-and-forth conversation on the tablet and the laptop has no stuck states.

### Phase 3: Your own voice
- You record about 15 to 20 minutes on the Jarvis → Voice page (the recorder is built).
- One training run with the Colab notebook (`docs/jarvis-voice/train_piper_voice.ipynb`, free GPU, about 1 to 2 h), upload the model.
- Piper runs on the VM (fast on ARM CPU); every Jarvis answer is spoken in your voice. Kokoro or the device's own voice is the fallback.
- **Your part:** recording plus pressing Run in Colab. Everything else is automated.

### Phase 4: Everything Jarvis can do (tools)
| Area | Tools |
|---|---|
| Phones (all family phones ticked) | where is, battery, refresh location, ring, show a message, lock (confirm), **SMS read/summarise** (from Stashr Android), **notifications today**, missed calls |
| Combined view | "status of everyone": one merged answer from the laptop, tablet and all phones, naming the device for each part |
| Home / tablet / TV | play a song or playlist (YouTube Music / Spotify), **play a YouTube video of someone**, pause, volume, open an app, scenes, wake the PC |
| Mail and calendar | read and summarise unread mail, search mail, today's meetings; **sending mail waits for your yes** |
| Info | weather (Open-Meteo, home plus where you are), news headlines, cricket score, Google search, deep research with sources |
| Stashr data | money this month, bills due, reminders, WhatsApp sends, LinkedIn applications and pending questions, server health |
| Actions | add a reminder, schedule a WhatsApp message (confirm), timers and alarms on the tablet |
| Laptop | open a URL on the laptop's Stashr page, laptop battery and online state (from the browser) |
- **Done when:** one script runs each tool against test data, plus one batched device pass on the tablet and one phone.

### Phase 5: Personal assistant behaviour
- **Morning brief** at your chosen time (spoken on the tablet, text on Telegram): weather, today's reminders and bills, important
  mail and SMS, job applications since yesterday, family status.
- **Proactive alerts** (OpenJarvis `proactive_agent` idea): a family phone battery under 15% away from home, a bill due
  tomorrow, a LinkedIn question waiting, rain before you leave. Quiet hours respected.
- **Evening summary** (optional): what happened today.

### Phase 6: Full UI
- Website Jarvis page: talk orb with live waveform, transcript with tool chips (what Jarvis looked at), memory page, settings
  (voice, model, which phones, quiet hours, brief time), activity log.
- Tablet: full-screen Jarvis with the same orb, big text for answers, quick buttons (Music, Where is everyone, Brief).
- Phones: optional "Ask Jarvis" tile in Stashr Android (the same server API).

### Phase 7: Learning and logs
- Every turn logged in Mongo (question, tools, answer, time, model, errors), kept 60 days, like the LinkedIn run log.
- Weekly report: most-failed questions, slow answers, Groq limits hit.
- Your corrections ("no, I meant mummy's phone") are saved as examples; the nightly run fine-tunes `stashr-jarvis` on them
  next to the LinkedIn model, promoted only if it scores better.

---

## 5. Safety rules (unchanged)
- Sending messages or mail, locking phones and scheduling WhatsApp always wait for your "yes".
- Only phones you ticked in Jarvis → Phones are read or controlled.
- Passwords and the vault are never read by Jarvis or sent to any AI.
- The live We Three database stays read-only.
- Private data (mail, SMS bodies) stays on the VM's local model unless you switch on "allow cloud for private data".

## 6. What you need to do
1. Put the 3 Groq keys in `~/stashr/server/config.env` on the VM (`GROQ_API_KEY`, `GROQ_API_KEY_2`, `GROQ_API_KEY_3`) and restart `stashr`.
2. Before the Oracle trial ends, set the VM back to **4 OCPU / 24 GB** (Edit → Edit shape). The plan is built for that.
3. Record your voice (Phase 3) and run the Colab notebook once.
4. For mail and calendar: one Google sign-in (OAuth) from the Jarvis settings page.

## 7. Order and rough effort
| Phase | Effort |
|---|---|
| 1 Brain upgrade | about 1 day |
| 2 Talk mode | about 1 day |
| 3 Your voice | about 2 h of your time plus 2 h setup |
| 4 Tools | 1 to 2 days |
| 5 Assistant behaviour | about half a day |
| 6 Full UI | about 1 day |
| 7 Learning and logs | about half a day |
