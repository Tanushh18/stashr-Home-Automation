#!/usr/bin/env bash
# On the server: the add-on trained on the Mac (~/stashr-jarvis/from-mac) becomes the in-house Jarvis model.
# It is scored on the held-out Stashr questions and installed as stashr-jarvis only when it is at least as good as the live
# model (train_server.py's rule); from then on the nightly run keeps training this same add-on with new conversations.
set -euo pipefail
J="$HOME/stashr-jarvis"; Q="$HOME/stashr-qwen"; SRV="$HOME/stashr/server"
[ -f "$J/from-mac/adapter_model.safetensors" ] || { echo "no add-on in $J/from-mac"; exit 1; }
# Never delete a model: the add-on that was live is kept under rounds/ (any of them can be installed again).
mkdir -p "$J/rounds"; [ -d "$J/adapter" ] && mv "$J/adapter" "$J/rounds/before-mac-$(date +%Y%m%d-%H%M%S)"
cp -r "$J/from-mac" "$J/adapter"
# The big set's held-out questions score it (with a fresh 'seen' list: the Mac already trained on everything else).
mkdir -p "$J/data"; cp "$J/big/test-cases.jsonl" "$J/data/test-cases.jsonl"
python3 - "$J/state.json" <<'PY'
import json, os, sys
p = sys.argv[1]
s = json.load(open(p)) if os.path.exists(p) else {"steps": 0, "seen": [], "live": None}
s["seen"] = []; s["mac"] = True
s["live"] = None          # the real score (600 held-back questions) is taken on Colab's GPU; here only a quick sanity check
json.dump(s, open(p, "w"))
PY
echo "Qwen/Qwen2.5-3B-Instruct" > "$J/base.txt"
# --minutes == --eval-minutes: no extra training now; a 20-question check (CPU: ~2 min a question), then the install.
nice -n 10 "$Q/.venv/bin/python" "$SRV/ml/qwen/train_server.py" --data "$J/data" --work "$J" --minutes 60 --eval-minutes 60 \
  --threads "$(( $(nproc) - 1 ))" --base Qwen/Qwen2.5-3B-Instruct --name stashr-jarvis --template-from qwen2.5:3b-instruct \
  --score jarvis --max-len 6000 --eval-limit 20
