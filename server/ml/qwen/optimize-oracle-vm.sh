#!/usr/bin/env bash
# Reversible resource profile for Stashr's 4-OCPU / 24-GB Oracle ARM VM.
# Dry-run by default; no model is pulled/deleted and no training data is changed.
# Apply: sudo bash optimize-oracle-vm.sh --apply [--pause-cpu-training]
# Optional download: --pull-gemma (requires the same disk/RAM preflight).
set -Eeuo pipefail
APPLY=0; PAUSE_TRAINING=0; PULL_GEMMA=0
for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=1 ;;
    --pause-cpu-training) PAUSE_TRAINING=1 ;;
    --pull-gemma) PULL_GEMMA=1 ;;
    -h|--help) echo "Usage: $0 [--apply] [--pause-cpu-training] [--pull-gemma]"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done
need() { command -v "$1" >/dev/null 2>&1 || { echo "Missing command: $1" >&2; exit 1; }; }
need systemctl; need awk; need df; need free
ROOT_AVAIL_KB=$(df -Pk / | awk 'NR==2 {print $4}')
ROOT_AVAIL_GB=$((ROOT_AVAIL_KB / 1024 / 1024))
RAM_TOTAL_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
ARCH=$(uname -m); CORES=$(nproc)
echo "Oracle VM AI optimization preflight"
echo "  architecture: $ARCH"; echo "  CPUs: $CORES"; echo "  RAM: $((RAM_TOTAL_MB / 1024)) GiB"; echo "  root free: $ROOT_AVAIL_GB GiB"
free -h; echo; ollama list 2>/dev/null || true; echo
if (( RAM_TOTAL_MB < 18000 )); then echo "Warning: detected less than 18 GB RAM; intended profile is for 24 GB."; fi
if (( ROOT_AVAIL_GB < 6 )); then echo "Refusing: less than 6 GiB free disk." >&2; exit 1; fi
if (( PULL_GEMMA == 1 && ROOT_AVAIL_GB < 8 )); then echo "Refusing Gemma pull: keep at least 8 GiB free disk." >&2; exit 1; fi
DROPIN_DIR=/etc/systemd/system/ollama.service.d
DROPIN=$DROPIN_DIR/90-stashr-resource-profile.conf
STASHR_DROPIN_DIR=/etc/systemd/system/stashr.service.d
STASHR_DROPIN=$STASHR_DROPIN_DIR/90-ai-cpu-profile.conf
BACKUP_ROOT=/var/backups/stashr-ai-optimizer
STAMP=$(date +%Y%m%d-%H%M%S); BACKUP=$BACKUP_ROOT/$STAMP

if (( APPLY == 0 )); then
  echo "DRY RUN only. Planned changes:"
  echo "  - keep Ollama on 127.0.0.1:11434; one model and one parallel request"
  echo "  - unload idle models after 3 minutes; cap Ollama at 12 GiB RAM"
  echo "  - lower Ollama CPU and I/O scheduling priority"
  echo "  - limit Jarvis local inference to 2 CPU threads and a 3-minute keep-alive"
  if (( PAUSE_TRAINING )); then echo "  - pause the legacy nightly CPU fine-tuning timer (preserve all model/data files)"; fi
  if (( PULL_GEMMA )); then echo "  - pull gemma3:4b; no existing model will be removed"; fi
  echo "No configuration is changed in dry-run mode."; exit 0
fi
if (( EUID != 0 )); then echo "Run with sudo when using --apply." >&2; exit 1; fi

install -d -m 700 "$BACKUP"
for spec in "ollama:$DROPIN" "stashr:$STASHR_DROPIN"; do
  name=${spec%%:*}; file=${spec#*:}
  if [[ -f "$file" ]]; then cp -a "$file" "$BACKUP/previous-$name.conf"; else touch "$BACKUP/previous-$name.absent"; fi
done
if systemctl is-enabled --quiet stashr-qwen-train.timer 2>/dev/null; then echo enabled > "$BACKUP/qwen-timer-state"; else echo not-enabled > "$BACKUP/qwen-timer-state"; fi

install -d "$DROPIN_DIR" "$STASHR_DROPIN_DIR"
cat > "$DROPIN" <<'UNIT'
[Service]
Environment="OLLAMA_HOST=127.0.0.1:11434"
Environment="OLLAMA_KEEP_ALIVE=3m"
Environment="OLLAMA_NUM_PARALLEL=1"
# 3 loaded at once: the small chat models stay in memory (the AI gateway keeps them loaded) next to one bigger model,
# so a switch between them is not a 10-70 s reload. The memory limits leave room for the three.
Environment="OLLAMA_MAX_LOADED_MODELS=3"
Environment="OLLAMA_MAX_QUEUE=8"
CPUWeight=40
IOWeight=40
Nice=5
MemoryHigh=13G
MemoryMax=15G
UNIT
cat > "$STASHR_DROPIN" <<'UNIT'
[Service]
Environment="JARVIS_THREADS=2"
Environment="JARVIS_KEEP_ALIVE=3m"
CPUWeight=140
IOWeight=120
OOMScoreAdjust=-100
UNIT

if (( PAUSE_TRAINING )); then
  # Stops only the schedule/active training job. Model files, adapters and datasets remain untouched.
  systemctl disable --now stashr-qwen-train.timer 2>/dev/null || true
  systemctl stop stashr-qwen-train.service 2>/dev/null || true
fi
systemctl daemon-reload
systemctl restart ollama
if systemctl cat stashr.service >/dev/null 2>&1; then systemctl restart stashr.service; fi
sleep 3
if ! systemctl is-active --quiet ollama; then
  echo "Ollama did not return to active state. Inspect systemctl status ollama --no-pager" >&2
  echo "Backups: $BACKUP"; exit 1
fi
if (( PULL_GEMMA )); then ollama pull gemma3:4b; fi
echo
echo "Applied successfully. Existing models and training data were not deleted."
echo "Backups: $BACKUP"
echo "Check: systemctl status ollama stashr deal-radar --no-pager"
echo "Check: curl -fsS http://127.0.0.1:11434/api/tags"
echo "If training was paused, restore schedule with: sudo systemctl enable --now stashr-qwen-train.timer"
echo "Rollback: remove the two 90-*.conf drop-ins, restore any previous files from $BACKUP,"
echo "          then run: sudo systemctl daemon-reload && sudo systemctl restart ollama stashr"
