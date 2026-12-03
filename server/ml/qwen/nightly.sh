#!/usr/bin/env bash
# The server's own training run (stashr-qwen-train.timer, 03:00 India time): LinkedIn ~2.5 h (Sundays ~5.5 h), then Jarvis
# ~3 h (Sundays 5 h).
# Builds the data from tonight's export (your facts + answers, written by the 02:30 learning) and trains the 0.5B model where
# it stopped last time. It replaces the live model only when it scores at least as well (see train_server.py).
set -euo pipefail
Q="$HOME/stashr-qwen"; SRV="$HOME/stashr/server"
# Training writes checkpoints on this disk: with less than 6 GiB free it does not start (a full disk would stop Stashr itself).
FREE_GB=$(df -Pk "$HOME" | awk 'NR==2 {print int($4/1048576)}')
if [ "$FREE_GB" -lt 6 ]; then echo "$(date -Is) training skipped: only ${FREE_GB} GiB free on the disk (needs 6)" >> "$Q/train.log"; exit 0; fi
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
# (never deleted: the old add-on and its state are kept under rounds/)
[ -f "$Q/base.txt" ] && [ "$(cat "$Q/base.txt")" != "$BASE" ] && mkdir -p "$Q/rounds" && K="$Q/rounds/base-change-$(date +%Y%m%d-%H%M%S)" && mkdir -p "$K" && { [ -d "$Q/adapter" ] && mv "$Q/adapter" "$K/"; [ -f "$Q/state.json" ] && mv "$Q/state.json" "$K/"; true; }
echo "$BASE" > "$Q/base.txt"
nice -n 19 "$Q/.venv/bin/python" "$SRV/ml/qwen/train_server.py" --data "$Q/data" --work "$Q" --minutes "$MIN" --threads "$THREADS" --base "$BASE" || echo "linkedin training failed" >> "$Q/train.log"

# ---- Jarvis, every night: a SMALL training run on the newest conversations (Groq's answers), continuing the add-on of the last
# monthly Colab round (ml/jarvis/install_adapter.py puts it in ~/stashr-jarvis/adapter). The big round (train + full test) is on
# Colab once a month; the Jarvis page shows when it is due. Here: ~2 h, a 20-question check, installed only if not worse.
J="$HOME/stashr-jarvis"
if [ -f "$J/adapter/adapter_config.json" ]; then
  # Never delete a model: tonight's starting point is kept (a worse score only means it is not installed, nothing is removed).
  mkdir -p "$J/rounds" && cp -r "$J/adapter" "$J/rounds/nightly-$(date +%Y%m%d)-start"
  set +e
  node "$SRV/ml/jarvis/buildData.js" "$J/data" >> "$J/train.log" 2>&1
  BUILT=$?
  set -e
  if [ "$BUILT" = "0" ]; then
    # the lessons in the in-house model's fixed prompt form (the form it is asked in)
    for f in train valid test-cases; do [ -f "$J/data/$f.jsonl" ] && node "$SRV/ml/jarvis/toLocalForm.js" "$J/data/$f.jsonl" "$J/data/$f.local" >> "$J/train.log" 2>&1 && mv "$J/data/$f.local" "$J/data/$f.jsonl"; done
    JMIN=120; [ "$(date +%u)" = "7" ] && JMIN=240
    nice -n 19 "$Q/.venv/bin/python" "$SRV/ml/qwen/train_server.py" --data "$J/data" --work "$J" --minutes "$JMIN" --threads "$THREADS" \
      --base Qwen/Qwen2.5-3B-Instruct --name stashr-jarvis --template-from qwen2.5:3b-instruct --score jarvis --max-len 4000 \
      --eval-limit 20 --eval-minutes 45 || echo "jarvis nightly training failed" >> "$J/train.log"
  fi
fi
