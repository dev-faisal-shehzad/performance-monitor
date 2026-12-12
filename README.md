# Performance Monitor

A **transparent**, openly-installed device agent for **macOS, Windows or Linux**. Its primary job is **system health & performance monitoring** — periodic CPU/RAM/disk/swap snapshots with a plain-language verdict on why a machine feels slow. Secondarily it keeps a light **activity record** (foreground app, screenshots, on-screen text, composed messages, OS notifications), read only from OS-surfaced data.

Data is buffered locally in **SQLite** and synced to your server. Two receivers are bundled:
- [`server-example/`](server-example/) — SQLite-backed, same home network (LAN)
- [`vercel-receiver/`](vercel-receiver/README.md) — Vercel + Supabase, works across different networks, with dashboard login and multi-machine support

> This tool is intended for a parent/guardian on their own minor child's device, **openly installed** (a named, visible service — not a hidden process). Laws on monitoring minors vary by country — confirm your local rules before deploying.

---

## Quick Install

### macOS / Linux

```bash
curl -fsSL https://github.com/dev-faisal-shehzad/performance-monitor/releases/latest/download/install.sh | \
  GUARDIAN_INGEST_URL=https://your-server.vercel.app/api/v1/ingest \
  GUARDIAN_TOKEN=your-token \
  SUPABASE_URL=https://your-project.supabase.co \
  SUPABASE_ANON_KEY=sb_publishable_... \
  bash
```

### Windows (PowerShell)

```powershell
$env:GUARDIAN_INGEST_URL="https://your-server.vercel.app/api/v1/ingest"
$env:GUARDIAN_TOKEN="your-token"
$env:SUPABASE_URL="https://your-project.supabase.co"
$env:SUPABASE_ANON_KEY="sb_publishable_..."
irm https://github.com/dev-faisal-shehzad/performance-monitor/releases/latest/download/install.ps1 | iex
```

> `SUPABASE_URL` and `SUPABASE_ANON_KEY` are optional but enable **instant command delivery** (Supabase Realtime). Without them the agent falls back to polling every 2 seconds.

The installer:
1. Downloads the latest release to `~/.performance-monitor` (macOS/Linux) or `%USERPROFILE%\.performance-monitor` (Windows)
2. Installs Node dependencies
3. Creates `config.json` with your server URL and token
4. **Automatically installs and starts** a background service (launchd on macOS, Scheduled Task `PerformanceMonitor` on Windows) that starts at every login

---

## Windows Installation (detailed)

### Requirements

- Windows 10 or 11
- PowerShell 5.1+ (built into Windows — no install needed)
- Internet connection

### Step 1 — Open PowerShell

Press `Win + X` → **Windows PowerShell** (or **Terminal**). No admin rights needed.

### Step 2 — Run the installer

```powershell
$env:GUARDIAN_INGEST_URL="https://your-server.vercel.app/api/v1/ingest"
$env:GUARDIAN_TOKEN="your-token"
$env:SUPABASE_URL="https://your-project.supabase.co"
$env:SUPABASE_ANON_KEY="sb_publishable_..."
irm https://github.com/dev-faisal-shehzad/performance-monitor/releases/latest/download/install.ps1 | iex
```

The installer will:
- Download and install **Node.js 20** via nvm-windows (if not already installed)
- Clone the agent to `%USERPROFILE%\.performance-monitor`
- Create `config.json` with your server details
- Register a **Scheduled Task** named `PerformanceMonitor` that starts the agent at login and restarts it if it crashes
- Add `pm` to your PATH so you can run it from any terminal

### Step 3 — Open a new terminal and verify

```powershell
pm status
```

You should see sync counts increasing as data is collected and pushed.

### Step 4 — Grant permissions (optional but recommended)

Windows does not require special permissions for most features. Screenshots and app usage work out of the box. If you want notification capture, run:

```powershell
pm perms
```

### Windows `pm` commands

```powershell
pm status              # sync status + event counts
pm messages            # typed messages
pm events              # all recent events
pm activity            # foreground app log
pm screenshots         # screenshot log
pm system              # CPU / RAM / disk history

pm sync                # push data to server now
pm collect             # collect once

pm service status      # is PerformanceMonitor task running?
pm service start       # start it
pm service stop        # stop it
pm service restart     # restart it

pm config              # show config
pm config set server.ingestUrl https://...   # change server URL
pm config set deviceLabel "Child's PC"       # rename this device

pm update              # update to latest release (preserves config)
```

### Uninstall on Windows

```powershell
pm service uninstall
Remove-Item -Recurse -Force "$env:USERPROFILE\.performance-monitor"
```

Then remove `%USERPROFILE%\.local\bin` from your PATH in System Properties → Environment Variables if desired.

### What Windows users see

The agent runs as a background process under the `PerformanceMonitor` Scheduled Task. In Task Manager it appears as `node.exe` — a standard system process. There is no tray icon or visible window.

---

## `pm` Command Reference

After install, open a **new terminal** and use the `pm` command from anywhere:

### Status & Logs

```bash
pm status              # sync status + event type counts
pm messages            # typed messages & on-screen text
pm events              # all recent events
pm events screen_text  # filter by type
pm activity            # foreground app log
pm screenshots         # screenshot log
pm system              # CPU / RAM / disk history
```

### Local Dashboard

```bash
pm server start        # start dashboard on http://localhost:4000 + open browser
pm server stop         # stop it
pm server status       # check if running
```

### Agent Control

```bash
pm sync                # push buffered data to server now
pm collect             # run all collectors once
pm start               # start agent in foreground (Ctrl+C to stop)
pm perms               # check OS permissions
pm grant               # open macOS permission settings
```

### Background Service

```bash
pm service status      # is the background service running?
pm service start       # start it
pm service stop        # stop it
pm service restart     # restart it
pm service install     # install as auto-start service (runs at every login)
pm service uninstall   # remove the auto-start service
```

### Config

```bash
pm config                                        # show current config
pm config get server.ingestUrl                   # read a value
pm config set server.ingestUrl https://...       # change server URL
pm config set server.enrollmentToken abc123      # change token
pm config set deviceLabel "Child's MacBook"      # change device name
```

### Update

```bash
pm update              # update to latest release
```

---

## Architecture

```
collectors ──write──▶ SQLite (local buffer) ──read──▶ sync client ──POST──▶ server
                           │                                │
                      survives offline              idempotent by uuid

dashboard ──queue command──▶ server ◀──poll /commands── agent (every few seconds)
```

- Every event has a device-generated UUID → server upserts by UUID, so retried batches are no-ops
- Events sync as JSON batches (`POST /ingest`); screenshot files upload separately (`PUT /assets/:uuid`)
- Synced data is pruned from local buffer immediately after upload (zero local retention by default)
- Agent polls the server for dashboard commands: **Capture now**, **Sync now**, **Restart**, config updates

---

## What it collects

| Collector | What | Permission needed |
|---|---|---|
| `system_stats` | CPU, RAM, disk, swap, top processes, pressure verdict | None |
| `app_usage` | Foreground app + window title | Screen Recording (macOS) |
| `screenshot` | JPEG of screen (every 5 min + on focus/click) | Screen Recording |
| `screen_text` | Visible text via Accessibility API | Accessibility |
| `typed_message` | Message being composed (captured on send) | Accessibility |
| `notification` | OS notification banners | Full Disk Access (macOS) |

All data comes from OS-surfaced APIs — never from another app's private/encrypted storage.

---

## Dashboard

The [Vercel receiver](vercel-receiver/README.md) dashboard has five pages:

| Page | URL | What's there |
|---|---|---|
| Overview | `/` | System pressure, event counts, permission status |
| Cap | `/screenshots` | Screenshot gallery with bulk select, download, delete |
| Text | `/text` | Typed messages + on-screen text, searchable |
| Activity | `/information` | Full event log with filters |
| Machines | `/machines` | All connected devices, server config editor |

Dashboard auto-refreshes every **2 minutes**. Use **Sync now** on the Cap or Text pages to push data immediately without waiting for the 30-minute sync interval.

---

## Server config (editable from dashboard)

The Machines page → Server Config section lets you change these values live from the dashboard — changes are pushed to all connected agents within seconds:

| Key | Default | What it controls |
|---|---|---|
| `GUARDIAN_TOKEN` | — | Agent authentication token |
| `DASHBOARD_USER` | — | Dashboard login username |
| `DASHBOARD_PASS` | — | Dashboard login password |
| `SESSION_SECRET` | — | Cookie signing secret |
| `SUPABASE_BUCKET` | `screenshots` | Storage bucket name |
| `AGENT_STORE_EVENTS` | `true` | Whether to sync activity events to server |
| `AGENT_STORE_SCREENSHOTS` | `true` | Whether to upload screenshots to server |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are bootstrap-only — always set via environment variables, never stored in the database.

---

## Vercel Receiver Setup

1. **Create a Supabase project** (free tier works) — keep it public storage
2. **Run the schema** in Supabase SQL Editor:
   ```sql
   -- paste contents of vercel-receiver/schema.sql
   ```
3. **Deploy to Vercel:**
   ```bash
   cd vercel-receiver && npx vercel
   ```
4. **Set environment variables** (via Vercel dashboard or CLI):
   ```
   SUPABASE_URL=https://xxxx.supabase.co
   SUPABASE_SERVICE_ROLE_KEY=sb_secret_...
   SUPABASE_BUCKET=screenshots
   GUARDIAN_TOKEN=your-long-random-token
   DASHBOARD_USER=admin
   DASHBOARD_PASS=your-password
   SESSION_SECRET=another-long-random-string
   ```
5. **Redeploy** after setting env vars: `vercel --prod`
6. **Install the agent** on the monitored device using the Quick Install command above

---

## Permissions (macOS)

```bash
pm perms     # check current status
pm grant     # open the right System Settings panes
```

| Permission | What it enables |
|---|---|
| Screen Recording | Screenshots + window titles |
| Accessibility | On-screen text + typed message capture |
| Full Disk Access | Notification capture |

System health (CPU/RAM/disk) needs **no permission** on any platform.

---

## Manual Setup (without installer)

```bash
git clone https://github.com/dev-faisal-shehzad/performance-monitor.git
cd performance-monitor
nvm use          # Node 20 (pinned in .nvmrc)
npm install
cp config.example.json config.json   # edit: set server.ingestUrl + server.enrollmentToken
npm start        # run agent
```

One-shot commands:
```bash
npm run collect:once    # run all collectors once
npm run sync:once       # push buffered data once
npm run check:perms     # print permission status
npm run server:example  # start local example server on :4000
npm run server:vercel   # start Vercel receiver locally on :4000
```

---

## Config Reference

Key settings in `config.json` (see `config.example.json` for all options):

```json
{
  "deviceId": "child-macbook",
  "deviceLabel": "Child's MacBook",
  "server": {
    "ingestUrl": "https://your-server.vercel.app/api/v1/ingest",
    "enrollmentToken": "your-token"
  },
  "intervals": {
    "collectSeconds": 2,
    "syncSeconds": 1800,
    "commandsSeconds": 2,
    "screenshotSeconds": 300,
    "systemSeconds": 60
  },
  "retention": {
    "keepSyncedDays": 0
  }
}
```

Env overrides: `GUARDIAN_CONFIG`, `GUARDIAN_INGEST_URL`, `GUARDIAN_ASSET_URL`, `GUARDIAN_TOKEN`, `GUARDIAN_DB_PATH`.
