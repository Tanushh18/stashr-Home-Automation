#!/usr/bin/env bash
# One-time setup on the Oracle VM (1 core, 6 GB) for the LinkedIn suggestion model. Run on the VM:  bash ~/stashr/server/ml/qwen/setup-vm.sh
#  - Ollama serving stashr-qwen (starts as plain Qwen2.5-0.5B-Instruct; the nightly training replaces it once it scores better)
#  - Python (CPU PyTorch + PEFT) for training, the base model downloaded once
#  - the nightly timer: 03:00 India time, ~2.5 h every night, ~5.5 h on Sundays, lowest priority
set -euo pipefail
SRV="$HOME/stashr/server"; Q="$HOME/stashr-qwen"; mkdir -p "$Q"
command -v ollama >/dev/null || curl -fsSL https://ollama.com/install.sh | sh
sudo mkdir -p /etc/systemd/system/ollama.service.d
# One model, one request at a time; unloaded after 10 idle minutes so the night's training has the memory.
printf '[Service]\nEnvironment="OLLAMA_HOST=127.0.0.1:11434"\nEnvironment="OLLAMA_KEEP_ALIVE=10m"\nEnvironment="OLLAMA_NUM_PARALLEL=1"\nEnvironment="OLLAMA_MAX_LOADED_MODELS=1"\n' | sudo tee /etc/systemd/system/ollama.service.d/stashr.conf >/dev/null
sudo systemctl daemon-reload && sudo systemctl restart ollama && sleep 3
# Day one: the plain model with Stashr's chat format, so suggestions work before the first night.
ollama pull qwen2.5:0.5b-instruct
sed 's#^FROM .*#FROM qwen2.5:0.5b-instruct#' "$SRV/ml/qwen/Modelfile" > "$Q/Modelfile.start"
ollama create stashr-qwen -f "$Q/Modelfile.start"
# Training: CPU PyTorch + PEFT, and the base model once.
sudo apt-get install -y python3-venv >/dev/null
python3 -m venv "$Q/.venv"
"$Q/.venv/bin/pip" install -q --upgrade pip
"$Q/.venv/bin/pip" install -q torch --index-url https://download.pytorch.org/whl/cpu
"$Q/.venv/bin/pip" install -q transformers peft accelerate safetensors sentencepiece
# llama.cpp's GGUF converter (Ollama 0.40+ only imports GGUF): the source of the llama-cpp-python package on PyPI.
if ! ls -d "$HOME"/llamacpp-src/*/vendor/llama.cpp >/dev/null 2>&1; then
  mkdir -p "$HOME/llamacpp-src"
  URL=$(curl -s https://pypi.org/pypi/llama-cpp-python/json | python3 -c 'import json,sys; print([u["url"] for u in json.load(sys.stdin)["urls"] if u["packagetype"]=="sdist"][0])')
  curl -sSL "$URL" | tar xz -C "$HOME/llamacpp-src"
fi
"$Q/.venv/bin/python" -c "from transformers import AutoModelForCausalLM, AutoTokenizer as T; T.from_pretrained('Qwen/Qwen2.5-0.5B-Instruct'); AutoModelForCausalLM.from_pretrained('Qwen/Qwen2.5-0.5B-Instruct')"
# Stashr uses it.
CFG="$HOME/stashr/server/config.env"
grep -q '^OLLAMA_URL=' "$CFG" || echo 'OLLAMA_URL=http://127.0.0.1:11434' >> "$CFG"
grep -q '^OLLAMA_MODEL=' "$CFG" || echo 'OLLAMA_MODEL=stashr-qwen' >> "$CFG"
sudo systemctl restart stashr
# The nightly training.
sudo tee /etc/systemd/system/stashr-qwen-train.service >/dev/null <<UNIT
[Unit]
Description=Stashr: nightly training of the LinkedIn suggestion model
After=network-online.target ollama.service
[Service]
Type=oneshot
User=$USER
Environment=HOME=$HOME
ExecStart=$SRV/ml/qwen/nightly.sh
Nice=19
CPUWeight=10
IOSchedulingClass=idle
TimeoutStartSec=7h
UNIT
sudo tee /etc/systemd/system/stashr-qwen-train.timer >/dev/null <<UNIT
[Unit]
Description=Stashr: train the LinkedIn suggestion model every night at 03:00 India time
[Timer]
OnCalendar=*-*-* 03:00:00 Asia/Kolkata
Persistent=true
[Install]
WantedBy=timers.target
UNIT
sudo systemctl daemon-reload && sudo systemctl enable --now stashr-qwen-train.timer
systemctl list-timers stashr-qwen-train.timer --no-pager | head -3
curl -s 127.0.0.1:11434/api/chat -d '{"model":"stashr-qwen","stream":false,"format":"json","messages":[{"role":"user","content":"Question: Do you have experience with Python?\nType: choice\nOptions: \"Yes\", \"No\""}]}' | head -c 200; echo
echo "Done. Training log: ~/stashr-qwen/train.log   Run one now: sudo systemctl start stashr-qwen-train.service"
