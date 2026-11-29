#!/usr/bin/env bash
# The first big Jarvis training, on the Mac (Apple MLX; about 50-100x faster than the server's CPU). docs/JARVIS_PLAN_2.md
#   bash server/ml/jarvis/train_mac.sh            fetch the dataset from the server, train, send the add-on to the server
#   bash server/ml/jarvis/train_mac.sh --resume   continue an interrupted run
# Needs ~/stashr-mlx (.venv with mlx-lm, base-3b-4bit = mlx-community/Qwen2.5-3B-Instruct-4bit) and the server key at
# ~/Desktop/Tanush/oracle-stashr-server.key. Afterwards the server builds stashr-jarvis from the add-on (merge, GGUF, Ollama)
# and keeps improving it every night from new conversations (ml/qwen/nightly.sh).
set -euo pipefail
M="$HOME/stashr-mlx"; KEY="$HOME/Desktop/Tanush/oracle-stashr-server.key"; VM="ubuntu@130.210.11.74"
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$M/data"
# The focused set (every Stashr function, some general): ~3-4 h on an 8 GB M1. FULL=1 takes the whole set instead.
scp -q -i "$KEY" "$VM:stashr-jarvis/big/$([ "${FULL:-0}" = 1 ] && echo train || echo focused).jsonl" "$M/data/all.jsonl"
scp -q -i "$KEY" "$VM:stashr-jarvis/big/test-cases.jsonl" "$M/data/test-cases.jsonl"
# 2% for MLX's own validation loss; the real score (same tool as Groq) is the server's, on test-cases.jsonl.
"$M/.venv/bin/python" - "$M/data" <<'PY'
import json, sys, random
d = sys.argv[1]
from transformers import AutoTokenizer
tok = AutoTokenizer.from_pretrained(f"{d}/../base-3b-4bit")
def fits(line):
    # A lesson longer than the limit loses its answer when cut: nothing to learn, and the loss turns into NaN.
    ex = json.loads(line)
    try:
        r = tok.apply_chat_template(ex["messages"], tools=ex.get("tools"), tokenize=True, return_dict=False)
        n = len(r["input_ids"] if hasattr(r, "keys") else r)
    except Exception:
        return False
    return n <= 2000 and any(m.get("role") == "assistant" and (m.get("content") or m.get("tool_calls")) for m in ex["messages"][-1:])
allrows = [l for l in open(f"{d}/all.jsonl") if l.strip()]
rows = [l for l in allrows if fits(l)]
print(f"kept {len(rows)} of {len(allrows)} (the rest are longer than 2000 tokens or have no answer)")
random.seed(7); random.shuffle(rows)
n = max(20, len(rows) // 50)
open(f"{d}/valid.jsonl", "w").writelines(rows[:n]); open(f"{d}/train.jsonl", "w").writelines(rows[n:])
print(f"train {len(rows) - n}, valid {n}")
PY
N=$(wc -l < "$M/data/train.jsonl")
RESUME=(); [ "${1:-}" = "--resume" ] && [ -f "$M/adapters/adapters.safetensors" ] && RESUME=(--resume-adapter-file "$M/adapters/adapters.safetensors")
cat > "$M/lora.yaml" <<YAML
model: "$M/base-3b-4bit"
train: true
data: "$M/data"
adapter_path: "$M/adapters"
fine_tune_type: lora
batch_size: 1
iters: $N
num_layers: 8
learning_rate: 1.0e-4
mask_prompt: true
grad_checkpoint: true
max_seq_length: 2048
steps_per_report: 25
steps_per_eval: 1000
val_batches: 20
save_every: 200
lora_parameters:
  rank: 8
  scale: 20.0
  dropout: 0.0
YAML
# Low priority so the Mac stays usable; one pass over every example.
nice -n 10 "$M/.venv/bin/python" -m mlx_lm lora --config "$M/lora.yaml" ${RESUME[@]+"${RESUME[@]}"} 2>&1 | tee -a "$M/train.log"
"$M/.venv/bin/python" "$HERE/mlx_to_peft.py" "$M/adapters" "$M/peft-adapter"
ssh -i "$KEY" "$VM" 'mkdir -p ~/stashr-jarvis/from-mac'
scp -q -i "$KEY" "$M"/peft-adapter/* "$VM:stashr-jarvis/from-mac/"
echo "Sent the add-on to the server (~/stashr-jarvis/from-mac). Install it there with ml/jarvis/install_from_mac.sh."
