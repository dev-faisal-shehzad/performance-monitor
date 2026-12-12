#!/usr/bin/env bash
# Performance Monitor — one-command installer
# Usage: curl -fsSL https://github.com/dev-faisal-shehzad/performance-monitor/releases/latest/download/install.sh | bash
# Or with config:
#   PM_INGEST_URL=https://... PM_TOKEN=... bash install.sh

set -e

REPO="dev-faisal-shehzad/performance-monitor"
INSTALL_DIR="$HOME/.performance-monitor"
NODE_VERSION="20.19.6"

echo "=== Performance Monitor Installer ==="

# ── helpers ──────────────────────────────────────────────────────────────────
need() { command -v "$1" >/dev/null 2>&1 || { echo "ERROR: $1 is required but not installed."; exit 1; }; }
info()  { echo "  → $*"; }

# ── Node.js check ─────────────────────────────────────────────────────────────
if command -v nvm >/dev/null 2>&1; then
  info "Using nvm to activate Node $NODE_VERSION"
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  # shellcheck disable=SC1091
  [ -s "$NVM_DIR/nvm.sh" ] && source "$NVM_DIR/nvm.sh"
  nvm install "$NODE_VERSION" --no-progress 2>/dev/null || true
  nvm use "$NODE_VERSION"
elif command -v node >/dev/null 2>&1; then
  NODE_MAJOR=$(node -e "process.stdout.write(process.version.split('.')[0].replace('v',''))")
  if [ "$NODE_MAJOR" -lt 18 ]; then
    echo "ERROR: Node.js 18+ is required (found $(node --version)). Install via https://nodejs.org or nvm."
    exit 1
  fi
  info "Using system Node $(node --version)"
else
  echo "ERROR: Node.js not found. Install Node 18+ from https://nodejs.org or via nvm."
  exit 1
fi

need curl
need git

# ── download latest release ───────────────────────────────────────────────────
LATEST=$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" | grep '"tag_name"' | sed 's/.*"tag_name": *"\(.*\)".*/\1/')
if [ -z "$LATEST" ]; then
  echo "ERROR: Could not fetch latest release from GitHub."
  exit 1
fi
info "Latest release: $LATEST"

if [ -d "$INSTALL_DIR" ]; then
  info "Updating existing install at $INSTALL_DIR"
  cd "$INSTALL_DIR"
  git fetch --tags --quiet
  git checkout -f "$LATEST" --quiet 2>/dev/null || git checkout -f "tags/$LATEST" --quiet
else
  info "Installing to $INSTALL_DIR"
  git clone --depth 1 --branch "$LATEST" "https://github.com/$REPO.git" "$INSTALL_DIR" --quiet
  cd "$INSTALL_DIR"
fi

# ── dependencies ─────────────────────────────────────────────────────────────
info "Installing dependencies..."
npm install --silent
if [ -f "vercel-receiver/package.json" ]; then
  cd vercel-receiver && npm install --silent && cd ..
fi

# ── config ────────────────────────────────────────────────────────────────────
if [ ! -f "$INSTALL_DIR/config.json" ]; then
  cp "$INSTALL_DIR/config.example.json" "$INSTALL_DIR/config.json"
  info "Created config.json from template"

  # Auto-fill from env vars if provided
  DEVICE_ID="$(hostname | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9-')"
  DEVICE_LABEL="$(hostname)"

  if [ -n "$PM_INGEST_URL" ] && [ -n "$PM_TOKEN" ]; then
    node -e "
const fs = require('fs');
const cfg = JSON.parse(fs.readFileSync('config.json', 'utf8'));
cfg.deviceId = process.env.DEVICE_ID || cfg.deviceId;
cfg.deviceLabel = process.env.DEVICE_LABEL || cfg.deviceLabel;
cfg.server.ingestUrl = process.env.PM_INGEST_URL;
cfg.server.assetUploadUrl = process.env.PM_INGEST_URL.replace(/\/ingest$/, '/assets');
cfg.server.enrollmentToken = process.env.PM_TOKEN;
if (process.env.SUPABASE_URL) cfg.supabaseUrl = process.env.SUPABASE_URL;
if (process.env.SUPABASE_ANON_KEY) cfg.supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
fs.writeFileSync('config.json', JSON.stringify(cfg, null, 2));
" DEVICE_ID="$DEVICE_ID" DEVICE_LABEL="$DEVICE_LABEL" PM_INGEST_URL="$PM_INGEST_URL" PM_TOKEN="$PM_TOKEN" SUPABASE_URL="$SUPABASE_URL" SUPABASE_ANON_KEY="$SUPABASE_ANON_KEY"
    info "Config set: ingestUrl=$PM_INGEST_URL, deviceId=$DEVICE_ID"
  else
    echo ""
    echo "  ⚠  Edit $INSTALL_DIR/config.json and set:"
    echo "       server.ingestUrl   — your Vercel receiver URL + /api/v1/ingest"
    echo "       server.enrollmentToken — your PM_TOKEN"
    echo "       deviceId / deviceLabel — unique name for this machine"
    echo ""
  fi
else
  info "config.json already exists — skipping"
fi

# ── macOS: grant permissions ──────────────────────────────────────────────────
if [ "$(uname)" = "Darwin" ]; then
  echo ""
  echo "  Checking macOS permissions..."
  npm run check:perms --prefix "$INSTALL_DIR" 2>/dev/null || true
fi

# ── macOS: install as launchd service ─────────────────────────────────────────
if [ "$(uname)" = "Darwin" ]; then
  echo ""
  info "Installing background service (auto-starts at login)..."
  bash "$INSTALL_DIR/deploy/macos/install.sh"
  echo "  ✓ Service installed — starts automatically at every login."
fi

# ── Install global `pm` command ───────────────────────────────────────────────
BIN_DIR="$HOME/.local/bin"
mkdir -p "$BIN_DIR"
cat > "$BIN_DIR/pm" << PMEOF
#!/usr/bin/env bash
exec node "$INSTALL_DIR/src/pm.js" "\$@"
PMEOF
chmod +x "$BIN_DIR/pm"

# Add ~/.local/bin to PATH if not already there
SHELL_RC=""
if [ -f "$HOME/.zshrc" ]; then SHELL_RC="$HOME/.zshrc"
elif [ -f "$HOME/.bashrc" ]; then SHELL_RC="$HOME/.bashrc"
fi
if [ -n "$SHELL_RC" ] && ! grep -q '\.local/bin' "$SHELL_RC" 2>/dev/null; then
  echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$SHELL_RC"
  info "Added ~/.local/bin to PATH in $SHELL_RC"
fi
export PATH="$HOME/.local/bin:$PATH"
info "Installed global command: pm"

echo ""
echo "=== Done! ==="
echo "  Install dir : $INSTALL_DIR"
echo "  Config      : $INSTALL_DIR/config.json"
echo ""
echo "  Commands (open a new terminal first):"
echo "    pm status          — sync status + event counts"
echo "    pm messages        — view typed messages"
echo "    pm sync            — push data to server now"
echo "    pm service start   — start background service"
echo "    pm config          — show config"
echo "    pm help            — all commands"
echo ""
echo "  Or run manually: cd $INSTALL_DIR && npm start"
