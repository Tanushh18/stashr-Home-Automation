#!/usr/bin/env bash
# Installs the Stashr Mac agent for this user: copies it to ~/Library/Application Support/Stashr, writes ~/.stashr-mac.json
# (server + token from the Jarvis page: "Pair this Mac"), and starts it with launchd at every login (restarted if it stops).
#   bash mac-agent/install.sh <token> [server]
# Remove: launchctl bootout gui/$(id -u)/com.stashr.mac; rm ~/Library/LaunchAgents/com.stashr.mac.plist ~/.stashr-mac.json
set -euo pipefail
TOKEN="${1:?usage: install.sh <mac_token> [server]}"
SERVER="${2:-https://api.130-210-11-74.sslip.io}"
NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "Node.js is needed (brew install node)"; exit 1; }
DIR="$HOME/Library/Application Support/Stashr"
mkdir -p "$DIR" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cp "$(dirname "$0")/stashr-mac.js" "$DIR/stashr-mac.js"
umask 077
printf '{ "server": "%s", "token": "%s" }\n' "$SERVER" "$TOKEN" > "$HOME/.stashr-mac.json"
PLIST="$HOME/Library/LaunchAgents/com.stashr.mac.plist"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.stashr.mac</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$DIR/stashr-mac.js</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/stashr-mac.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/stashr-mac.log</string>
</dict></plist>
EOF
launchctl bootout "gui/$(id -u)/com.stashr.mac" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Stashr Mac agent installed and running. Log: ~/Library/Logs/stashr-mac.log"
