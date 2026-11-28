#!/usr/bin/env bash
# The server's own training run (stashr-qwen-train.timer, 03:00 India time): every night ~2.5 h, Sundays ~5.5 h.
# Builds the data from tonight's export (your facts + answers, written by the 02:30 learning) and trains the 0.5B model where
# it stopped last time. It replaces the live model only when it scores at least as well (see train_server.py).
set -euo pipefail
Q="$HOME/stashr-qwen"; SRV="$HOME/stashr/server"
MIN=150; [ "$(date +%u)" = "7" ] && MIN=330                      # Sunday: the weekly long run
cd "$Q"
# Your answers come from the 02:30 export; before the first export, the built-in questions alone.
EXTRA=(); [ -f "$HOME/stashr/li-train.json" ] && EXTRA=(--server "$HOME/stashr/li-train.json")
node "$SRV/ml/qwen/buildData.js" "$Q/data" "${EXTRA[@]}" >> "$Q/train.log" 2>&1
exec nice -n 19 "$Q/.venv/bin/python" "$SRV/ml/qwen/train_server.py" --data "$Q/data" --work "$Q" --minutes "$MIN" --threads 1
