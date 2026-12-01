# Stashr local form-agent test (feature branch)

This branch provides two separate paths:

1. **Owned demo lab:** Stashr Hub reads its own demo activity through Android Accessibility and asks Qwen3-0.6B INT4, running on the tablet, for one safe UI action at a time. No screenshot or form tree is sent to a cloud model.
2. **LinkedIn Easy Apply:** the existing Hub runner reads LinkedIn's Accessibility tree locally, sends one page of field metadata to the server, and fills/verifies returned answers. Exact profile rules and the saved answer bank are first; Groq is preferred for suitable unknown text questions. Sensitive or uncertain questions are sent back for confirmation. The server's fine-tuned stashr-qwen remains the suggestion/learning model.

The demo is intentionally not a real job application. Its final button records a local success screen only.

## On-device model

- Model: `litert-community/Qwen3-0.6B`, dynamic INT4 model file `Qwen3-0.6B_dynamic_wi4b32_afp32.litertlm` (about 328 MiB).
- LiteRT-LM downloads the model into Stashr Hub's app-private storage on the first test run. The weights are not packaged in the APK.
- The Hub tries GPU first and uses CPU if GPU initialization is unavailable.
- Keep Wi-Fi enabled for the first download and allow at least 400 MiB free app storage. Actual speed and memory use depend on the Samsung tablet chipset, RAM and Android build; this branch cannot benchmark the physical device remotely.
- The model receives only the local demo Accessibility text tree. It does not receive real candidate profile data.

## Laptop checks

Use JDK 21 for the Hub build and Node.js 22 for the server/web test commands.

```bash
git fetch origin
git checkout feat/visual-form-agent

cd server
npm ci
npm test
```

For the web app, in a second terminal:

```bash
cd client
npm ci
npm run lint
npm test
npm run build
npm run dev
```

Start the server using the repository's local environment and database configuration (`npm run dev:start` from `server`). Sign in to the local website, pair the Hub with that test server, and open `/job-agent-test`.

## Build and install the tablet APK

From the repository root:

```bash
cd hub-app
./gradlew testDebugUnitTest assembleDebug --no-daemon
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

On Windows use `gradlew.bat` instead of `./gradlew`. Enable Stashr Hub's Accessibility service, keep the tablet online, then start **Run demo application** from `/job-agent-test`. The first run downloads the local model. Later runs reuse the downloaded file.

The feature workflow also builds a debug APK and uploads the artifact `stashr-hub-visual-form-test-debug` for 14 days. Download that artifact from the GitHub Actions run for this branch and install the APK on the tablet.

## What the status means

- **Queued / Opening:** request reached the paired Hub and the local model is being prepared.
- **Observing:** an Accessibility text tree was read locally.
- **Acting:** one validated action was executed.
- **Completed:** the demo's exact success message was detected from Accessibility.
- **Failed / Cancelled:** the run stopped; inspect the event timeline for the reason.

For live LinkedIn jobs, the existing LinkedIn dashboard records `needs_answer`, `ready` (dry run), `applied` (only after the success confirmation), `failed` and related events. The existing submit setting remains an explicit gate; do not turn it on for bulk testing without reviewing the candidate, answers and destination.

## Server Qwen training

The tablet's Qwen3 model is only for local UI reasoning. The separate server model `stashr-qwen` remains the fine-tuned Qwen2.5-0.5B LinkedIn answer model. When this branch is merged into `main` and the updated server code is deployed to the Oracle VM, the existing `stashr-qwen-train.timer` / `nightly.sh` pipeline continues to export the answer bank, train, evaluate on held-out examples and promote only when its score is not worse. GitHub Actions does not train on personal application data.

## Safety boundary

The local form lab can only fill its own synthetic demo fields and use its own allow-listed buttons/options. It cannot drive LinkedIn or another third-party package. The live LinkedIn runner is a separate Accessibility integration; it keeps user-sensitive/unknown questions in the confirmation path and does not treat a page being filled as proof that an application was submitted.
