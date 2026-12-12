# Installing performance-monitor on Windows (10 / 11)

Install the agent on the Windows PC. Run everything **on that PC, as the user
being monitored** — no administrator rights are needed.

The installer keeps a single long-lived agent running: it collects on an
interval, syncs to the receiver and polls for dashboard commands (Capture now /
Sync now / Restart agent). It starts **at logon** and restarts itself if it
exits — the Windows equivalent of the macOS launchd unit.

## 1. Prerequisites

- **Node.js ≥ 18** — the official installer or nvm-windows. Check with `node -v`.
- The project folder on that PC (copy the repo, or `git clone` it).

`better-sqlite3`, `sharp` and `active-win` ship Windows x64 prebuilds, so no
build tools are required.

## 2. Install dependencies

```powershell
cd C:\path\to\performance-monitor
npm install
```

## 3. Create the config

```powershell
copy config.example.json config.json
notepad config.json
```

Set the device identity and the receiver URLs (the token must match the
receiver):

```json
{
  "deviceId": "lenovo-01",
  "deviceLabel": "Lenovo laptop",
  "server": {
    "ingestUrl": "http://192.168.1.20:4000/api/v1/ingest",
    "assetUploadUrl": "http://192.168.1.20:4000/api/v1/assets",
    "commandsUrl": "http://192.168.1.20:4000/api/v1/commands",
    "enrollmentToken": "test-token"
  }
}
```

- Replace `192.168.1.20` with the **receiver's LAN IP**. When the local
  `server-example` starts it prints the exact URLs to use
  (`[server] http://<ip>:4000/api/v1/ingest`); it binds all interfaces, so the
  Windows PC can reach it. Both machines must be on the same network.
- Using the Vercel receiver instead? Also set `intervals.commandsSeconds` to
  30–60.

## 4. Smoke-test before installing the service

```powershell
npm run check:perms      # Windows needs no special permission -> should report OK
npm run collect:once     # runs every collector once
npm run sync:once        # pushes to the receiver
```

If `sync:once` succeeds, the data shows up on the dashboard.

## 5. Install as a service (auto-start at logon)

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1
```

Registers a per-user Scheduled Task named **`PerformanceMonitor`** that starts at
logon and restarts if it exits. Logs are written to `logs\agent.log`.

## 6. Verify

```powershell
Get-ScheduledTask -TaskName PerformanceMonitor | Get-ScheduledTaskInfo
Get-Process node                     # the agent should be running
```

## Uninstall

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\uninstall.ps1
```

## What works on Windows

Windows needs **no special OS permission** — there are no permission prompts.

| Feature | Mechanism |
| --- | --- |
| Screenshots (interval / app-focus / on-click) | `screenshot-desktop` (GDI) |
| Active window (app, title, bounds) | `active-win` |
| On-screen text | UI Automation via PowerShell |
| Typed message (compose box) | UI Automation (focused field) |
| Click watcher | PowerShell `GetAsyncKeyState` poll |
| Notifications | `wpndatabase.db` (not yet live-verified) |
| Contacts | `data\contacts.json` (no address-book reader) |
| System stats | `systeminformation` |

## Troubleshooting

- **`running scripts is disabled on this system`** — the command already passes
  `-ExecutionPolicy Bypass`; if it still blocks, run it from a PowerShell prompt
  started as that user.
- **`sync failed / fetch failed`** — the PC can't reach the receiver: check the
  LAN IP, that the receiver is running, and the macOS firewall. Outbound traffic
  is allowed by default on Windows.
- **No screenshots on the dashboard** — confirm `config.json` still has the
  `screenshot`, `focusCapture`, `clickCapture` and `screenText` blocks (they're
  in `config.example.json`), and that the dashboard is filtered to this
  `deviceId`.
- **Console window at logon** — the task runs the agent via `cmd.exe`, so a
  console window is visible from logon onward. This is expected; the agent is
  meant to be openly installed, not hidden.
