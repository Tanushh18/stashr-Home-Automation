#!/usr/bin/env bash
# Safe, reversible Ollama resource tuning for the 4-OCPU / 24-GB Oracle VM.
# Dry-run by default. Run with --apply during a quiet period to change systemd.
# Optional: --pause-cpu-training pauses the old nightly CPU fine-tune timer.
# Optional: --pull-gemma downloads Gemma 3 4B only after checking free disk.
set -Eeuo pipefail

APPLY=0
PAUSE_TRAINING=0
PULL_GEMMA=0
for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=1 ;;
    --pause-cpu-training) PAUSE_TRAINING=1 ;;
    --pull-gemma) PULL_GEMMA=1 ;;
    -h|--help)
      echo "Usage: $0 [--apply] [--pause-cpu-training] [--pull-gemma]"
      echo "Default is a read-only dry run. No models are deleted."
      exit 0
      ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

need() { command -v "$1" >/dev/null 2>&1 || { echo "Missing command: $1" >&2; exit 1; }; }
need systemctl
need awk
need df
need free

ROOT_AVAIL_KB=$(df -Pk / | awk 'NR==2 {print $4}')
ROOT_AVAIL_GB=$((ROOT_AVAIL_KB / 1024 / 1024))
RAM_TOTAL_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
ARCH=$(uname -m)
CORES=$(nproc)

echo "Oracle VM AI optimization preflight"
echo "  architecture: $ARCH"
echo "  CPUs:         $CORES"
echo "  RAM:          $((RAM_TOTAL_MB / 1024)) GiB"
echo "  root free:    $ROOT_AVAIL_GB GiB"
echo
free -h
echo
ollama list 2>/dev/null || true
echo

if [[ "$ARCH" != "aarch64" && "$ARCH" != "arm64" ]]; then
  echo "Warning: expected ARM64 Oracle VM; review before applying."
fi
if (( RAM_TOTAL_MB < 18000 )); then
  echo "Warning: this profile was designed for a 24-GB VM; detected less than 18 GB RAM."
fi
if (( ROOT_AVAIL_GB < 6 )); then
  echo "Refusing: less than 6 GiB disk is free. Free disk before changing AI models." >&2
  exit 1
fi
if (( PULL_GEMMA == 1 && ROOT_AVAIL_GB < 8 )); then
  echo "Refusing Gemma download: keep at least 8 GiB free before downloading." >&2
  exit 1
fi

DROPIN_DIR=/etc/systemd/system/ollama.service.d
DROPIN=$DROPIN_DIR/90-stashr-resource-profile.conf
BACKUP_ROOT=/var/backups/stashr-ai-optimizer
STAMP=$(date +%Y%m%d-%H%M%S)
BACKUP=$BACKUP_ROOT/$STAMP

if (( APPLY == 0 )); then
  echo "DRY RUN only. Planned changes:"
  echo "  - Ollama bound to localhost (127.0.0.1:11434)"
  echo "  - one loaded model and one parallel request"
  echo "  - short idle retention (3 minutes)"
  echo "  - Ollama resource guard: MemoryHigh=10G, MemoryMax=12G"
  echo "  - lower CPU/I/O scheduling priority than application services"
  if (( PAUSE_TRAINING )); then echo "  - pause stashr-qwen-train.timer (reversible)"; fi
  if (( PULL_GEMMA )); then echo "  - pull gemma3:4b; no existing model will be deleted"; fi
  echo
  echo "Review, then rerun with --apply to make changes."
  exit 0
fi

if (( EUID != 0 )); then
  echo "Run with sudo when using --apply: sudo bash $0 --apply ..." >&2
  exit 1
fi

install -d -m 700 "$BACKUP"
if [[ -f "$DROPIN" ]]; then
  cp -a "$DROPIN" "$BACKUP/previous-ollama-override.conf"
  echo "present" > "$BACKUP/previous-override"
else
  echo "absent" > "$BACKUP/previous-override"
fi

if systemctl is-enabled --quiet stashr-qwen-train.timer 2>/dev/null; then
  echo "enabled" > "$BACKUP/qwen-timer-state"
else
  echo "not-enabled" > "$BACKUP/qwen-timer-state"
fi

install -d "$DROPIN_DIR"
cat > "$DROPIN" <<'UNIT'
[Service]
Environment="OLLAMA_HOST=127.0.0.1:11434"
Environment="OLLAMA_KEEP_ALIVE=3m"
Environment="OLLAMA_NUM_PARALLEL=1"
Environment="OLLAMA_MAX_LOADED_MODELS=1"
Environment="OLLAMA_MAX_QUEUE=8"
CPUWeight=40
IOWeight=50
Nice=5
MemoryHigh=10G
MemoryMax=12G
UNIT

if (( PAUSE_TRAINING )); then
  # Keep the service and all training data; only pause its schedule.
  systemctl disable --now stashr-qwen-train.timer 2>/dev/null || true
  echo "CPU training timer paused. Restore with: sudo systemctl enable --now stashr-qwen-train.timer"
fi

systemctl daemon-reload
systemctl restart ollama
sleep 3
if ! systemctl is-active --quiet ollama; then
  echo "Ollama did not return to active state. Inspect: systemctl status ollama --no-pager" >&2
  echo "Backup: $BACKUP"
  exit 1
fi

if (( PULL_GEMMA )); then
  command -v ollama >/dev/null 2>&1 || { echo "Ollama CLI not found." >&2; exit 1; }
  ollama pull gemma3:4b
fi

echo
echo "Applied. Existing models and app configuration were not deleted or rewritten."
echo "Backup: $BACKUP"
echo "Check: systemctl status ollama --no-pager"
echo "Check: curl -fsS http://127.0.0.1:11434/api/tags"
echo "Rollback override: remove $DROPIN, then restore the saved previous file if one existed,"
echo "                  run 'sudo systemctl daemon-reload && sudo systemctl restart ollama'."
echo "If the training timer was paused, restore it with 'sudo systemctl enable --now stashr-qwen-train.timer'."
