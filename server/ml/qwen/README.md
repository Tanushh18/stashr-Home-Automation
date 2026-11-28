# Local Qwen model for LinkedIn answers

`stashr-qwen` is Qwen2.5-1.5B-Instruct fine-tuned with LoRA on Stashr's LinkedIn form questions. It runs on the Oracle VM through
Ollama and **only suggests**: when a form asks something the rules and your answer bank do not know, its guess is shown in the
Telegram question as a one-tap answer. It never fills a form by itself.

## Scores (held-out questions, never trained on)
| | right | confidently wrong |
|---|---|---|
| Qwen2.5-1.5B base | 31% | 2 |
| fine-tuned, 250 steps | 56% | 11 |
| fine-tuned + grounding check | 54% | 7 |
| rules + answer bank (utils/liSeed.js) | 100% of 306 | 0 |

The rules do the real work; the model helps with new questions.

## Retrain
1. `node ml/qwen/buildData.js ~/qwen-lab/data [harvest.jsonl ...]`: train / valid / test in the server's exact prompt format.
2. On a Mac (MLX): `python -m mlx_lm lora --model mlx-community/Qwen2.5-1.5B-Instruct-4bit --train --data data --adapter-path adapters --iters 250 --batch-size 1 --num-layers 16 --learning-rate 1e-4 --max-seq-length 1536 --mask-prompt --grad-checkpoint`
3. Score: `python ml/qwen/evaluate.py mlx-community/Qwen2.5-1.5B-Instruct-4bit data adapters [--gate]`
4. Merge: `python -m mlx_lm fuse --model mlx-community/Qwen2.5-1.5B-Instruct-4bit --adapter-path adapters --save-path fused-1.5b --dequantize`
5. Copy `fused-1.5b/`, `Modelfile` and `setup-vm.sh` to the VM and run `bash setup-vm.sh` there (the VM's Ollama quantizes to q4_K_M).

## Learns by itself
- **Instantly:** every answer you give in Telegram or on the website goes into the answer bank (used directly next time) and is
  shown to the model with each new question (the 8 most similar answers), so suggestions improve without retraining.
- **Nightly:** the server writes your facts and all your answers to `~/stashr/li-train.json` (`exportTraining`).
- **Weekly (Mac):** `retrain.sh` pulls that file, fine-tunes, scores on the held-out questions and replaces the VM's model only
  when the new one scores at least as well (points = right - 2 x confidently wrong). Turn it on once:
  `cp ml/qwen/com.stashr.qwen-retrain.plist ~/Library/LaunchAgents/ && launchctl load ~/Library/LaunchAgents/com.stashr.qwen-retrain.plist`

## Server
`OLLAMA_URL` and `OLLAMA_MODEL` in `config.env`. The form reply never waits for it (a 1-core CPU is slow); the suggestion is made
right after, before the Telegram question goes out.
