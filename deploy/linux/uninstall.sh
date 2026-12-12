#!/usr/bin/env bash
# Removes the guardian-agent systemd user service. Run as the same user.
set -euo pipefail

UNIT="guardian-agent.service"
UNIT_DIR="$HOME/.config/systemd/user"

systemctl --user disable --now "$UNIT" 2>/dev/null || true
rm -f "$UNIT_DIR/$UNIT"
systemctl --user daemon-reload
echo "Removed $UNIT"
