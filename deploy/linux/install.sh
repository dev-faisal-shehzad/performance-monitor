#!/usr/bin/env bash
# Installs performance-monitor as a systemd *user* service (Restart=always).
# Run this on the CHILD'S Linux machine, as that user. No sudo needed.
set -euo pipefail

UNIT="performance-monitor.service"
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
UNIT_DIR="$HOME/.config/systemd/user"

# Resolve node, falling back to an nvm-managed install. nvm is not on PATH in a
# non-login shell, and systemd won't load it either — so we source nvm here only
# to find node, then bake its ABSOLUTE path into the unit (which works without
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

if [ -z "$NODE_BIN" ]; then
  echo "error: node not found on PATH" >&2
  exit 1
fi
if [ ! -f "$PROJECT_DIR/config.json" ]; then
  echo "warning: $PROJECT_DIR/config.json not found — copy config.example.json to config.json and set your server first." >&2
fi

mkdir -p "$UNIT_DIR" "$PROJECT_DIR/logs"

sed -e "s|{{NODE}}|$NODE_BIN|g" \
    -e "s|{{PROJECT_DIR}}|$PROJECT_DIR|g" \
    "$PROJECT_DIR/deploy/linux/performance-monitor.service.template" > "$UNIT_DIR/$UNIT"

systemctl --user daemon-reload
systemctl --user enable --now "$UNIT"

# Let the service run without the user being logged in.
loginctl enable-linger "$USER" 2>/dev/null || \
  echo "note: could not enable linger; the agent runs only while the user is logged in."

echo "Installed $UNIT"
echo "  unit:   $UNIT_DIR/$UNIT"
echo "  status: systemctl --user status $UNIT"
echo "  logs:   journalctl --user -u $UNIT -f"
echo
echo "NOTE: Wayland restricts window titles/screenshots. On X11 it works directly;"
echo "      on Wayland you may need a portal or an X11 session."
