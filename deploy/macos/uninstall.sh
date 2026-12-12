#!/usr/bin/env bash
# Removes the performance-monitor LaunchAgent. Run as the same user.
set -euo pipefail

LABEL="ai.guardian.agent"
UID_NUM="$(id -u)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true
rm -f "$PLIST"
echo "Removed $LABEL and $PLIST"
