#!/usr/bin/env bash
# Puts the fine-tuned local Qwen model on the Oracle VM (run ON the VM, from the folder holding fused-1.5b/ and Modelfile).
#   scp -i <key> -r fused-1.5b Modelfile setup-vm.sh ubuntu@<vm>:~/stashr-qwen/   (from the Mac)
#   cd ~/stashr-qwen && bash setup-vm.sh                                        (on the VM)
set -euo pipefail
command -v ollama >/dev/null || curl -fsSL https://ollama.com/install.sh | sh
# One small model, kept loaded, one request at a time: right for 1 CPU core and 6 GB.
sudo mkdir -p /etc/systemd/system/ollama.service.d
printf '[Service]\nEnvironment="OLLAMA_HOST=127.0.0.1:11434"\nEnvironment="OLLAMA_KEEP_ALIVE=-1"\nEnvironment="OLLAMA_NUM_PARALLEL=1"\nEnvironment="OLLAMA_MAX_LOADED_MODELS=1"\n' | sudo tee /etc/systemd/system/ollama.service.d/stashr.conf >/dev/null
sudo systemctl daemon-reload && sudo systemctl restart ollama && sleep 3
ollama create stashr-qwen -q q4_K_M -f Modelfile           # imports the safetensors and quantizes to 4-bit (~1 GB)
rm -rf fused-1.5b                                          # the 3 GB copy is not needed any more
# Tell Stashr about it, once.
CFG=~/stashr/server/config.env
grep -q '^OLLAMA_URL=' "$CFG" || echo 'OLLAMA_URL=http://127.0.0.1:11434' >> "$CFG"
grep -q '^OLLAMA_MODEL=' "$CFG" || echo 'OLLAMA_MODEL=stashr-qwen' >> "$CFG"
sudo systemctl restart stashr
time curl -s 127.0.0.1:11434/api/chat -d '{"model":"stashr-qwen","stream":false,"format":"json","messages":[{"role":"user","content":"Question: Do you have experience with Python?\nType: choice\nOptions: \"Yes\", \"No\""}]}' | head -c 300; echo
echo "Done: Stashr now asks stashr-qwen for suggestions on LinkedIn questions it cannot answer."
