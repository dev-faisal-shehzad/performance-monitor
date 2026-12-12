#!/usr/bin/env bash
# Installs performance-monitor as a per-user launchd LaunchAgent (starts at login,
# restarts if it exits). Run this on the CHILD'S Mac, as that user. No sudo.
set -euo pipefail

LABEL="com.performance.monitor"
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
UID_NUM="$(id -u)"

# Resolve node, falling back to an nvm-managed install. nvm is not on PATH in a
# non-login shell, and launchd won't load it either — so we source nvm here only
# to find node, then bake its ABSOLUTE path into the plist (which works without
# nvm). Re-run this installer after an `nvm install`/version switch.
resolve_node() {
  if command -v node >/dev/null 2>&1; then command -v node; return; fi
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [ -s "$NVM_DIR/nvm.sh" ]; then
    # shellcheck disable=SC1091
    . "$NVM_DIR/nvm.sh" >/dev/null 2>&1 || true
    nvm which current 2>/dev/null || command -v node 2>/dev/null || true
  fi
}
NODE_BIN="$(resolve_node)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

if [ -z "$NODE_BIN" ]; then
  echo "error: node not found on PATH" >&2
  exit 1
fi
if [ ! -f "$PROJECT_DIR/config.json" ]; then
  echo "warning: $PROJECT_DIR/config.json not found — copy config.example.json to config.json and set your server first." >&2
fi

mkdir -p "$HOME/Library/LaunchAgents" "$PROJECT_DIR/logs"

sed -e "s|{{LABEL}}|$LABEL|g" \
    -e "s|{{NODE}}|$NODE_BIN|g" \
    -e "s|{{PROJECT_DIR}}|$PROJECT_DIR|g" \
    "$PROJECT_DIR/deploy/macos/com.performance.monitor.plist.template" > "$PLIST"

# Reload cleanly — bootout first (handles both fresh install and update).
launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true
launchctl bootout "gui/$UID_NUM" "$PLIST" 2>/dev/null || true
sleep 1
launchctl bootstrap "gui/$UID_NUM" "$PLIST" || true
launchctl enable "gui/$UID_NUM/$LABEL" 2>/dev/null || true
launchctl kickstart -k "gui/$UID_NUM/$LABEL" 2>/dev/null || true

echo "Installed $LABEL (starts at login, restarts if it exits)"
echo "  plist:  $PLIST"
echo "  logs:   $PROJECT_DIR/logs/agent.{out,err}.log"
echo "  status: launchctl print gui/$UID_NUM/$LABEL | grep -E 'state|pid'"
echo

# --- Permissions ----------------------------------------------------------
# macOS does NOT let any installer grant these silently — the user must toggle
# them. What we can do: run the self-check (which also triggers the Screen
# Recording prompt by capturing once), then open the exact panes and show the
# node path to add for Full Disk Access (that one never prompts — it's manual).
echo "Checking permissions (this may raise a Screen Recording prompt — click Allow)…"
"$NODE_BIN" "$PROJECT_DIR/src/index.js" --check-perms || true
echo
echo "To finish, grant these to the agent's node binary, then the agent picks them up on its next restart:"
echo
echo "  1) Full Disk Access  (needed for notification capture — no prompt, add it by hand):"
echo "       • Opening: System Settings → Privacy & Security → Full Disk Access"
echo "       • Click +, press Cmd+Shift+G, and paste this exact path:"
echo "           $NODE_BIN"
echo "  2) Screen Recording  (needed for screenshots + window titles):"
echo "       • Opening: System Settings → Privacy & Security → Screen Recording"
echo "       • Turn on the entry for node (or your terminal), if not already on."
echo
# Open the two panes for them (best-effort; ignore failures on headless installs).
open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles" 2>/dev/null || true
open "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture" 2>/dev/null || true
echo "After granting, restart the agent:  launchctl kickstart -k gui/$UID_NUM/$LABEL"
