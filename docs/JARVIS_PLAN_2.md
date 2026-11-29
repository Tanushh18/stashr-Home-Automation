# Jarvis round 3: every Stashr function, all devices, a much bigger training set

Asked for (2026-11-29): train Jarvis on a large Stashr + general dataset (including public datasets), let it do every Stashr
function (WhatsApp/SMS sending on/off, smart home, location, send a URL to WhatsApp from the tablet, …), play songs/files on a
chosen device (tablet or Mac, it asks which), call someone from a phone, one switch on the website that turns Jarvis on/off on
every device, and all devices kept in sync through the Stashr Android app.

## 1. The honest limit: training speed
| Where | Speed for the 3B model | 5,000 examples take |
|---|---|---|
| Oracle VM CPU (now) | ~5 min per example (the tool list is ~2,000 tokens) | ~17 days of nights |
| **Free GPU: Kaggle (30 h/week T4/P100) or Google Colab (T4)** | ~1–2 s per example | **~1.5–3 h, once** |

So the big dataset is trained **once on a free GPU** (a notebook you press Run on; it uploads the result to the server by
itself), and the VM keeps learning **nightly** from your new conversations on top of it. Nothing else changes for you.
Note: fine-tuning does not pour "all general knowledge" into a 3B model; it already knows general facts, and Groq + web search
cover the rest. Training teaches it **how to use every Stashr tool, your Hinglish style and your family's words**.

## 2. The dataset (built by script, kept in the repo: `server/ml/jarvis/dataset/`)
| Part | Size (target) | Source |
|---|---|---|
| Stashr actions: every tool × many phrasings (English, Hindi, Hinglish), with the right tool call | ~3,000 | generated from the tool list + Groq paraphrases, checked by code |
| Stashr questions: "how do I turn on SMS sending", "what is ggnHome admin" | ~500 | generated from `docs/STASHR_FUNCTIONS.md` (below) |
| Your real conversations (Groq as teacher) | grows daily | `JarvisTurn` log |
| Jarvis persona | 517 | huggingface.co/datasets/Anant1/Jarvis-Training-Data (rewritten to "made by Tanush for Stashr") |
| General tool calling | ~2,000 sampled | Salesforce/xlam-function-calling-60k, glaiveai/glaive-function-calling-v2 (Apache/CC-BY) |
| Hinglish | ~1,000 sampled | findnitai/english-to-hinglish, agarwalayushi/hinglish |
| Smart home phrasing | ~500 | danielrosehill/Smart-Home-Sentences (CC-BY), luvox-ai/smarthome-toolcall-regional |
| Wake word "Hey Jarvis" | — | not for the language model: openWakeWord's ready "hey_jarvis" model; the Kaggle wake-word audio set can fine-tune it later |
Held out: 10% of every part for the score. The LinkedIn model keeps its own dataset (forms) and is not mixed.

## 3. Every Stashr function as a Jarvis tool
`docs/STASHR_FUNCTIONS.md`: every page and function in plain words (467 server routes in 41 areas, 24 tablet commands,
phone app commands). Jarvis gets tools grouped by area, so the prompt stays short:
- **WhatsApp sender:** on/off, today's report, retry a sheet, pause, test message, **send a URL/text to a person or group via the tablet**
- **SMS sender:** on/off, status, test
- **Smart home:** TV/tablet (already), scenes, schedules, screen off, camera snapshot/live, arm/disarm, speed test, Wi-Fi scan, show map/room/today, slideshow
- **Location:** where is X, fresh location, places, who is home, history (already) + share location link
- **Money and bills:** spend, bills due, mark paid, add expense
- **Reminders:** add (already), list, cancel
- **Jobs:** LinkedIn/Naukri on/off, status, pending questions, answer one
- **Servers / infra:** status, which site is down, restart a service (asks first)
- **Projects, Photos, Vault overview** (never passwords)
- **Media:** play a song/video/playlist or a file **on a chosen device**: TV, tablet, Mac, a phone. "Kahan chalau? Tablet ya Mac?" when not said
- **Phones:** ring, lock, message (already) + **call someone** (the phone dials; asks first) + open an app/URL on a phone
Risky actions (sending, calling, locking, turning a sender off, restarting) always ask "yes?" first.

## 4. Devices
- **Jarvis master switch** on the website (Jarvis page, top): off = every device stops listening and answering (tablet, website, phones, Mac); synced at once.
- **Device picker:** each device reports what it can play/do; Jarvis asks which one when there is a choice and remembers the last pick.
- **Sync through the Stashr Android app:** phones report status and receive Jarvis commands (call, open URL, play, notices) over the existing push channel; the same Jarvis on/off state on every device.
- **Mac:** the Stashr website/extension link (exists) gets play file/URL, and battery/online.

## 5. Order
1. `STASHR_FUNCTIONS.md` + the grouped tool set + the master switch + device picker (server + website) → test on VM.
2. Dataset builder + Kaggle/Colab notebook (GPU training, uploads GGUF + adapter to the VM).
3. Tablet (Hub) commands: send URL/text to WhatsApp, play file, master switch → one Hub release, tested over USB.
4. Phone app (Stashr Android): call, open URL/app, play, Jarvis switch → one app release.
5. Nightly CPU learning continues on top of the GPU model.
