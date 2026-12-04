#!/usr/bin/env bash
# Installs the Stashr AI Gateway next to the existing services on the Oracle VM. Safe to re-run.
#   bash deploy/ai-gateway/install.sh                       # preflight only: changes nothing
#   sudo bash deploy/ai-gateway/install.sh --apply --pull-model --domain ai.your-domain.com
# It never stops or restarts Stashr, Jarvis, Deal Radar or Ollama, never rewrites the Caddyfile (it appends a block only when the domain
# resolves to this VM and the block is absent), and never deletes a model.
set -euo pipefail
APPLY=0; PULL=0; DOMAIN=""; APP_DIR="${APP_DIR:-$HOME/stashr}"; PORT="${AI_GATEWAY_PORT:-8788}"; MODEL="qwen3.5:9b"
while [ $# -gt 0 ]; do case "$1" in --apply) APPLY=1;; --pull-model) PULL=1;; --domain) DOMAIN="$2"; shift;; --app-dir) APP_DIR="$2"; shift;; *) echo "unknown option $1"; exit 2;; esac; shift; done
ok(){ echo "  [ok]   $*"; }; warn(){ echo "  [warn] $*"; }; bad(){ echo "  [FAIL] $*"; FAILED=1; }; FAILED=0
echo "== Preflight"
[ "$(uname -m)" = "aarch64" ] && ok "ARM64 host" || warn "not aarch64 ($(uname -m))"
command -v node >/dev/null && ok "node $(node -v)" || bad "node missing"
command -v ollama >/dev/null && ok "ollama present" || bad "ollama missing"
[ -d "$APP_DIR/server/aiGateway" ] && ok "gateway code at $APP_DIR/server/aiGateway" || bad "pull the repo first: $APP_DIR/server/aiGateway not found"
FREE_GB=$(df -BG --output=avail / | tail -1 | tr -dc 0-9); [ "$FREE_GB" -ge 10 ] && ok "disk free ${FREE_GB} GB" || warn "only ${FREE_GB} GB free; the model needs ~7 GB"
RAM_GB=$(free -g | awk '/Mem:/{print $7}'); ok "RAM available ${RAM_GB} GB"
if ss -ltn 2>/dev/null | grep -E ':11434\b' | grep -vE '127\.0\.0\.1|\[::1\]' >/dev/null; then bad "Ollama is listening on a non-loopback address. Fix OLLAMA_HOST=127.0.0.1:11434 before exposing anything"; else ok "Ollama is not publicly bound"; fi
ss -ltn 2>/dev/null | grep -E ":$PORT\b" >/dev/null && warn "port $PORT is already in use (maybe a previous install)" || ok "port $PORT is free"
for s in ollama stashr caddy; do systemctl is-active --quiet "$s" 2>/dev/null && ok "$s service active (will not be touched)" || warn "$s service not active/unknown"; done
ollama list 2>/dev/null | sed 's/^/         /' || true
[ -f "$APP_DIR/server/aiGateway/.env" ] && ok ".env exists (will not be overwritten)" || warn "no aiGateway/.env yet"
if [ -n "$DOMAIN" ]; then
  RES=$(getent hosts "$DOMAIN" | awk '{print $1}' | head -1); MYIP=$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)
  [ -z "$RES" ] && bad "$DOMAIN does not resolve: create the DNS record first; this script will not invent one"
  [ -n "$RES" ] && [ -n "$MYIP" ] && [ "$RES" != "$MYIP" ] && bad "$DOMAIN resolves to $RES but this VM is $MYIP"
  [ -n "$RES" ] && [ "$RES" = "$MYIP" ] && ok "$DOMAIN -> $RES (this VM)"
  grep -q "$DOMAIN" /etc/caddy/Caddyfile 2>/dev/null && warn "Caddyfile already mentions $DOMAIN: will not add a second block"
fi
[ "$FAILED" = 1 ] && { echo "Preflight failed; nothing changed."; exit 1; }
[ "$APPLY" = 0 ] && { echo "Preflight passed. Re-run with --apply to install."; exit 0; }
[ "$(id -u)" = 0 ] || { echo "--apply needs sudo"; exit 1; }

echo "== Install"
cd "$APP_DIR/server"; sudo -u "${SUDO_USER:-ubuntu}" npm install --omit=dev --silent && ok "dependencies installed"
ENVF="$APP_DIR/server/aiGateway/.env"
if [ ! -f "$ENVF" ]; then
  umask 077; cp "$APP_DIR/server/aiGateway/.env.example" "$ENVF"; chown "${SUDO_USER:-ubuntu}" "$ENVF"; ok "created $ENVF (AI_KEY_PEPPER left empty on purpose: both the API and the gateway then derive it from the same SECRET_KEY in config.env)"
fi
UNIT=/etc/systemd/system/stashr-ai-gateway.service
sed -e "s|/home/ubuntu/stashr|$APP_DIR|g" -e "s|^User=ubuntu|User=${SUDO_USER:-ubuntu}|" "$APP_DIR/deploy/ai-gateway/stashr-ai-gateway.service" > "$UNIT.new"
if [ -f "$UNIT" ] && ! cmp -s "$UNIT" "$UNIT.new"; then cp "$UNIT" "$UNIT.bak.$(date +%s)"; warn "existing unit differed; backed it up"; fi
mv "$UNIT.new" "$UNIT"; systemctl daemon-reload; systemctl enable --now stashr-ai-gateway; ok "stashr-ai-gateway enabled and started"
if [ "$PULL" = 1 ]; then ollama list | grep -q "^$MODEL" && ok "$MODEL already installed" || { echo "  pulling $MODEL (about 6.6 GB)..."; ollama pull "$MODEL"; }; fi
if [ -n "$DOMAIN" ] && ! grep -q "$DOMAIN" /etc/caddy/Caddyfile 2>/dev/null; then
  cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak.$(date +%s)"; { echo; sed "s/ai.example.com/$DOMAIN/" "$APP_DIR/deploy/ai-gateway/Caddyfile.snippet"; } >> /etc/caddy/Caddyfile
  caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1 && systemctl reload caddy && ok "Caddy reloaded with $DOMAIN" || { warn "Caddy config invalid; restoring"; cp "$(ls -t /etc/caddy/Caddyfile.bak.* | head -1)" /etc/caddy/Caddyfile; }
fi
echo "== Verify"; sleep 2
curl -fsS "http://127.0.0.1:$PORT/v1/health" && echo && ok "gateway health" || bad "gateway did not answer on 127.0.0.1:$PORT (journalctl -u stashr-ai-gateway)"
echo "Next: in Stashr open AI Infrastructure, run the model test, enable a user, create a key. Then: node server/aiGateway/tools/live-check.js"
