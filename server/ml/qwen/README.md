# Local Qwen model for LinkedIn answers (trained on the server)

`stashr-qwen` is **Qwen2.5-0.5B-Instruct** with a LoRA adapter trained on Stashr's LinkedIn form questions and **your answers**.
It runs on the Oracle VM (1 CPU core, 6 GB) through Ollama and **only suggests**: when a form asks something the rules and your
answer bank do not know, its guess is shown in the Telegram question as a one-tap answer. It never fills a form by itself.

## How it learns (all on the server)
- **Instantly:** every answer you give (Telegram or website) goes into the answer bank and is used directly the next time; the
  model also sees the 8 most similar answers with each question, so suggestions improve at once.
- **Every night, 02:30 India time:** the learning run writes your facts and all your answers to `~/stashr/li-train.json`.
- **Every night, 03:00:** `stashr-qwen-train.timer` runs `nightly.sh`: about 2.5 h of training (Sundays about 5.5 h), lowest CPU
  priority, resuming where the last night stopped, **your newest answers first**, then the older examples again. Afterwards it
  scores itself on the held-out questions and replaces the live model **only when it scores at least as well**
  (points = right - 2 x confidently wrong). Log: `~/stashr-qwen/train.log`.

Why 0.5B: the 1.5B model does not fit in 6 GB for training. 0.5B trains in about 3 GB and answers about 3x faster on one core.
One training step takes roughly 40-70 s on one core, so a night trains about 120-200 examples and a Sunday about 400.

## Set up once (on the VM)
```
bash ~/stashr/server/ml/qwen/setup-vm.sh
```
Installs Ollama (starts with the plain 0.5B model so suggestions work from day one), CPU PyTorch + PEFT, the base model, the
`OLLAMA_URL` / `OLLAMA_MODEL` lines in `config.env`, and the nightly timer. Train once now: `sudo systemctl start stashr-qwen-train.service`.

## Files
- `buildData.js`: training / validation / held-out data in the server's exact prompt format (`--server li-train.json` adds your answers).
- `train_server.py`: the trainer (CPU, LoRA, time budget, resume, score, promote).
- `nightly.sh`, `setup-vm.sh`, `Modelfile` (Stashr's chat format for Ollama). New models reach Ollama as GGUF files made with llama.cpp's converter (`~/llamacpp-src`): Ollama 0.40+ no longer imports Qwen safetensors or LoRA adapters.
- `evaluate.py`: scores a model with MLX (for experiments on a Mac; not used by the server).

## Scores so far (held-out questions)
| | right | confidently wrong |
|---|---|---|
| Qwen2.5-1.5B base | 31% | 2 |
| 1.5B fine-tuned (250 steps) | 56% | 11 |
| rules + answer bank (`utils/liSeed.js`) | 100% of 308 | 0 |

The rules and your answers do the real work; the model helps with questions nobody has seen yet.


## How this feature uses the models

There are two different Qwen runtimes; the tablet model is not the LinkedIn answer model.

- **Tablet UI model:** Qwen3-0.6B INT4 is downloaded by Stashr Hub on the first local form-lab run (about 328 MiB). It reasons over the tablet's Accessibility text tree only. The model file lives in app-private storage, not in the APK. It is used for local UI decisions and does not receive candidate profile data or train itself.
- **LinkedIn answer model:** stashr-qwen remains the server's Qwen2.5-0.5B fine-tuned model and keeps learning from the question/answer export. For live form filling, Stashr first uses exact profile rules and the saved answer bank; Groq is tried first for suitable unknown text questions, while sensitive or uncertain questions are sent back for your answer. The local server Qwen remains a suggestion/fallback and its answers are only promoted by the existing training gate.

When this branch is merged into main and the updated server code is deployed to the Oracle VM, the VM's existing stashr-qwen-train.timer continues to export the LinkedIn bank and run nightly.sh. The trainer scores the candidate model on its held-out set and replaces the live stashr-qwen only when the score is not worse. GitHub Actions only runs tests/builds; it does not train on or upload your personal application data.
