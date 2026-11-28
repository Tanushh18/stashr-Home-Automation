#!/usr/bin/env bash
# Weekly retrain of the local LinkedIn model, run on the Mac (it has the GPU; the 1-core VM cannot train).
#  1. pulls ~/stashr/li-train.json from the VM (your facts + every answer you gave; written by the nightly learning)
#  2. builds the training data, fine-tunes Qwen2.5-1.5B (LoRA, MLX)
#  3. scores it on the held-out questions; only a model that scores at least as well as the live one is used
#  4. merges it, copies it to the VM and rebuilds stashr-qwen there (Ollama, q4_K_M)
# Install the weekly run (Sunday 02:30; runs at the next wake if the Mac was asleep):
#   cp ml/qwen/com.stashr.qwen-retrain.plist ~/Library/LaunchAgents/ && launchctl load ~/Library/LaunchAgents/com.stashr.qwen-retrain.plist
set -euo pipefail
LAB="${LAB:-$HOME/Desktop/Tanush/qwen-lab}"
REPO="${REPO:-$HOME/Desktop/Tanush/password-manager}"
KEY="${KEY:-$HOME/Desktop/Tanush/oracle-stashr-server.key}"
VM="${VM:-ubuntu@130.210.11.74}"
BASE="mlx-community/Qwen2.5-1.5B-Instruct-4bit"
PY="$LAB/.venv/bin/python"
STAMP=$(date +%Y%m%d-%H%M)
log() { echo "$(date '+%F %T') $*" | tee -a "$LAB/retrain.log"; }
cd "$LAB"
log "retrain $STAMP: pulling the server's training data"
scp -q -i "$KEY" "$VM:stashr/li-train.json" "$LAB/li-train.json" || { log "could not reach the VM; nothing changed"; exit 1; }
git -C "$REPO" pull -q origin main || true
node "$REPO/server/ml/qwen/buildData.js" "$LAB/data" --server "$LAB/li-train.json" $(ls "$LAB"/harvest*.jsonl 2>/dev/null || true) | tee -a "$LAB/retrain.log"
ROWS=$(wc -l < "$LAB/data/train.jsonl"); ITERS=$(( ROWS * 2 )); [ "$ITERS" -gt 2400 ] && ITERS=2400
log "training $ITERS steps on $ROWS examples"
"$PY" -m mlx_lm lora --model "$BASE" --train --data "$LAB/data" --adapter-path "$LAB/adapters-$STAMP" --iters "$ITERS" --batch-size 1 \
  --num-layers 16 --learning-rate 1e-4 --max-seq-length 1536 --mask-prompt --grad-checkpoint --steps-per-report 100 --steps-per-eval 600 --val-batches 20 --save-every 600 >> "$LAB/train-$STAMP.log" 2>&1
score() { "$PY" "$REPO/server/ml/qwen/evaluate.py" "$BASE" "$LAB/data" "$1" --gate 2>/dev/null | tail -1; }
NEW=$(score "$LAB/adapters-$STAMP"); log "new:  $NEW"
pts() { echo "$1" | sed -E 's/.*: ([0-9]+)\/[0-9]+ right.*wrong ([0-9]+).*/\1 \2/' | awk '{print $1 - 2*$2}'; }
NP=$(pts "$NEW"); OP=-999
if [ -L "$LAB/adapters-live" ]; then OLD=$(score "$LAB/adapters-live"); OP=$(pts "$OLD"); log "live: $OLD"; fi
if [ "$NP" -lt "$OP" ]; then log "the new model is not better ($NP < $OP points): the live one stays"; exit 0; fi
log "promoting ($NP >= $OP points): merging and sending to the VM"
rm -rf "$LAB/fused-1.5b" && "$PY" -m mlx_lm fuse --model "$BASE" --adapter-path "$LAB/adapters-$STAMP" --save-path "$LAB/fused-1.5b" --dequantize >> "$LAB/retrain.log" 2>&1
ssh -i "$KEY" "$VM" 'mkdir -p ~/stashr-qwen && rm -rf ~/stashr-qwen/fused-1.5b'
scp -q -r -i "$KEY" "$LAB/fused-1.5b" "$REPO/server/ml/qwen/Modelfile" "$VM:stashr-qwen/"
ssh -i "$KEY" "$VM" 'cd ~/stashr-qwen && ollama create stashr-qwen -q q4_K_M -f Modelfile >/dev/null && rm -rf fused-1.5b && echo ok' | tee -a "$LAB/retrain.log"
ln -sfn "$LAB/adapters-$STAMP" "$LAB/adapters-live"
log "done: stashr-qwen on the VM is the $STAMP model"
