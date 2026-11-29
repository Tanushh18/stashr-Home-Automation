#!/usr/bin/env bash
# The server's own training run (stashr-qwen-train.timer, 03:00 India time): LinkedIn ~2.5 h (Sundays ~5.5 h), then Jarvis
# ~3 h (Sundays 5 h).
# Builds the data from tonight's export (your facts + answers, written by the 02:30 learning) and trains the 0.5B model where
# it stopped last time. It replaces the live model only when it scores at least as well (see train_server.py).
set -euo pipefail
Q="$HOME/stashr-qwen"; SRV="$HOME/stashr/server"
MIN=150; [ "$(date +%u)" = "7" ] && MIN=330                      # Sunday: the weekly long run
cd "$Q"
# Your answers come from the 02:30 export; before the first export, the built-in questions alone.
EXTRA=(); [ -f "$HOME/stashr/li-train.json" ] && EXTRA=(--server "$HOME/stashr/li-train.json")
node "$SRV/ml/qwen/buildData.js" "$Q/data" "${EXTRA[@]}" >> "$Q/train.log" 2>&1
# Sized to the machine: one core is always left for Stashr. With 16 GB+ the 1.5B model trains (better answers); below, the 0.5B.
CORES=$(nproc); THREADS=$(( CORES > 1 ? CORES - 1 : 1 ))
MEM_GB=$(awk '/MemTotal/ {printf "%d", $2/1048576}' /proc/meminfo)
BASE="Qwen/Qwen2.5-0.5B-Instruct"; [ "$MEM_GB" -ge 16 ] && BASE="Qwen/Qwen2.5-1.5B-Instruct"
# A change of base starts a new adapter (an adapter only fits the base it was trained on).
[ -f "$Q/base.txt" ] && [ "$(cat "$Q/base.txt")" != "$BASE" ] && rm -rf "$Q/adapter" "$Q/state.json"
echo "$BASE" > "$Q/base.txt"
nice -n 19 "$Q/.venv/bin/python" "$SRV/ml/qwen/train_server.py" --data "$Q/data" --work "$Q" --minutes "$MIN" --threads "$THREADS" --base "$BASE" || echo "linkedin training failed" >> "$Q/train.log"

# ---- Jarvis: trained and tested on Colab's GPU (ml/jarvis/colab_round.py), installed with ml/jarvis/install_adapter.py.
# The server only collects the lessons (models/jarvisTurn.js) and runs the model; no Jarvis training on its CPU.
