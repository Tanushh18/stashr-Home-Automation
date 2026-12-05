# Oracle VM AI optimization and learning architecture

## Decision

Stashr is the central AI gateway for Stashr and Deal Radar. Keep the current learning pipelines and provider pool; do not merge model weights or train on raw user conversations.

- Local inference stays on Ollama.
- Groq remains the optional cloud teacher/inference provider through the existing Groq Pool.
- Deal Radar keeps its existing structured label -> train -> held-out evaluation loop.
- LinkedIn and Jarvis keep separate task-specific datasets and evaluation gates.
- General shared learning is opt-in per example and stores only sanitized, explicitly approved examples. No vault entries, credentials, SMS, email, financial records, personal conversations, or private app data enter shared training.
- Fine-tuning larger models happens on a temporary GPU runner. The Oracle VM serves inference and prepares datasets; it is not the training GPU.

## Why not replace Qwen immediately

The current VM already has four Ollama models and 12 GiB free disk at the last reported check. Keep all current model tags until their callers and quality are audited.

Benchmark candidates one at a time:
1. `gemma3:4b` — first general-purpose candidate for ARM CPU inference.
2. `phi4-mini` — second candidate, compare instruction following and latency.
3. Existing `stashr-qwen` and `stashr-jarvis` — task-specific baselines; do not delete.

Do not set a new default model until the same fixed evaluation set has been run against each candidate. Keep Jarvis's tool-calling tests separate from simple text-generation tests. Gemma 3 and Phi candidates are experiments, not a claim that they outperform the existing custom models.

## Production VM runtime profile

The VM has 4 OCPUs, 24 GiB RAM, ARM64, and about 12 GiB free disk in the last user-provided snapshot. Ollama should be deliberately constrained:

- Bind Ollama to `127.0.0.1:11434`; never expose the unauthenticated Ollama API publicly.
- Up to three models loaded at once (`OLLAMA_MAX_LOADED_MODELS=3`); one parallel request. The AI gateway keeps the small
  chat models (aliases `fast` / `tiny`, or under ~2.6 GB) loaded for good and loads the `balanced` / `quality` models in the
  background while a small one answers (`server/aiGateway/lib/warm.js`), so Stashr Chat never waits for a cold load.
- Keep an idle bigger model for 3 minutes, then unload.
- Bound Ollama memory at 15 GiB with a 13 GiB soft threshold (room for the small models and one bigger one).
- Lower Ollama CPU and I/O scheduling priority than Stashr API and Deal Radar.
- Keep existing model files and configuration. No automatic model deletion.
- Do not add swap or zram blindly; the root disk is only 45 GiB and currently has limited headroom.

The reversible script is `server/ml/qwen/optimize-oracle-vm.sh`. It is read-only by default. Run:
```bash
bash ~/stashr/server/ml/qwen/optimize-oracle-vm.sh
```
Review the preflight. To apply the Ollama resource profile:
```bash
sudo bash ~/stashr/server/ml/qwen/optimize-oracle-vm.sh --apply
```
To also pause the old nightly CPU fine-tuning timer (recommended after confirming the timer is enabled):
```bash
sudo bash ~/stashr/server/ml/qwen/optimize-oracle-vm.sh --apply --pause-cpu-training
```
To download Gemma 3 4B after applying the profile (only if the script confirms enough free disk):
```bash
sudo bash ~/stashr/server/ml/qwen/optimize-oracle-vm.sh --apply --pull-gemma
```
Do not combine `--pause-cpu-training` until you are ready to move that training schedule to a GPU runner. The script preserves the service, data, and model files; it only disables the timer schedule.

### Restore

Remove the added override:
```bash
sudo rm -f /etc/systemd/system/ollama.service.d/90-stashr-resource-profile.conf
sudo systemctl daemon-reload
sudo systemctl restart ollama
```
If the timer was paused:
```bash
sudo systemctl enable --now stashr-qwen-train.timer
```
The script creates a timestamped backup under `/var/backups/stashr-ai-optimizer/`; preserve it until the new runtime has been checked.

## Learning policy and pipeline

### Deal Radar
The existing pipeline already uses Groq to label examples, trains the compact DealModel, evaluates on a deterministic held-out split, and only promotes a model when it passes the regression gate. Keep this CPU-light structured model on the VM. Keep Groq quotas and concurrency bounded in the existing Groq Pool.

### LinkedIn suggestions
The existing Qwen pipeline trains the 0.5B/1.5B task model on the VM. Its nightly script can run for hours and also runs Jarvis training. Move transformer fine-tuning to a temporary GPU runner rather than the production Oracle VM. Preserve the dataset builder, held-out tests, adapter checkpoints, and promotion gate. Never promote a candidate that scores worse.

### Jarvis
Groq responses can be teacher examples only after sanitization and evaluation. Keep the fixed tool-selection test set. Do not train on tool execution results containing private content or secrets. Do not send private-only turns to Groq unless the owner's privacy setting explicitly permits it.

### General shared learning
Add only examples the owner explicitly marks as useful for training. Store:
- task category, sanitized prompt, approved target answer, source/provider/model, consent flag, evaluation status, created timestamp.
- no raw secrets, tokens, credentials, personal vault data, or unfiltered conversation history.

A teacher-generated answer is a candidate label, not ground truth. Require human approval or a deterministic verifier for labels before training. Split train/validation/test by stable example hash to prevent leakage. Version datasets and model artifacts; retain the last known-good adapter for rollback.

## Benchmark gate before switching defaults

Run each candidate on the same representative tests:
- 50 general assistant prompts (including Hinglish).
- 50 Jarvis tool-choice cases.
- 100 Deal Radar title/price extraction cases.
- 30 JSON-format reliability cases.
Measure exact-match/task accuracy, invalid JSON rate, first-token latency, total latency, peak RSS, and CPU saturation. A candidate becomes default only if it meets or beats the existing task-specific baseline without making the VM unresponsive.

## Current state known from the last VM snapshot

- Ollama service active.
- Models: `stashr-qwen`, `stashr-jarvis`, `qwen2.5:3b-instruct`, `qwen2.5:0.5b-instruct`.
- RAM: about 6.9 GiB used and 16 GiB available at snapshot time.
- Root disk: 33 GiB used, 12 GiB free.
- Stashr and Deal Radar systemd services active.
- The service listing showed `stashr-qwen-train.service` inactive/dead; it did not establish whether its timer is enabled. Check `systemctl list-timers --all | grep -i qwen` before changing training schedules.

## Important deployment boundary

Pushing these files to GitHub does not tune the live Oracle VM. The VM script must be copied/deployed and explicitly run on the VM. No model is pulled, removed, or switched by a Git push.
