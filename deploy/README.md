# Deploying performance-monitor

performance-monitor's headline job is **system health & performance monitoring**; it also keeps a light activity record for a guardian.

Run these **on the child's device, as that child's user account** — no `sudo`.
All three installers keep a single long-lived agent running (it collects on an
interval, syncs hourly and polls for dashboard commands via the in-process
scheduler) and restart it if it exits. That restart is also what makes the
dashboard's **Restart agent** button work: the agent exits and the supervisor
relaunches it. First:

```bash
cd /path/to/performance-monitor
npm install
cp config.example.json config.json   # set server.ingestUrl + enrollmentToken, deviceId + deviceLabel
```

If the receiver is the [Vercel receiver](../vercel-receiver/README.md), also set
`intervals.commandsSeconds` to 30–60 in `config.json`.

**Node via nvm:** the installers resolve node from nvm if it isn't on PATH, and
bake its **absolute path** into the unit (launchd/systemd don't load nvm). If you
later `nvm install` a new version or switch the default, **re-run the installer**
so the baked path stays valid.

## macOS (launchd)

```bash
bash deploy/macos/install.sh      # loads a LaunchAgent, starts it, logs to logs/
bash deploy/macos/uninstall.sh    # stops and removes it
```

Check it: `launchctl print gui/$(id -u)/ai.guardian.agent | grep -E 'state|pid'`
Logs: `logs/agent.out.log`, `logs/agent.err.log`.

**Permissions:** macOS needs Full Disk Access, Screen Recording and
Accessibility granted to the `node` binary — see
[Permissions (macOS only)](#permissions-macos-only) below. Without Screen
Recording, window titles and screenshots come back blank.

## Linux (systemd user service)

```bash
bash deploy/linux/install.sh      # enables + starts a --user service, enables linger
bash deploy/linux/uninstall.sh    # stops and removes it
```

Check it: `systemctl --user status performance-monitor.service`
Logs: `journalctl --user -u performance-monitor.service -f`

`enable-linger` lets it run without the user being logged in. Wayland restricts
window titles/screenshots; X11 works directly. There is no on-screen-text
collector on Linux; the other collectors run normally.

## Windows (Scheduled Task)

Run in PowerShell, as the child's user — no administrator needed:

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1    # starts at logon, restarts on exit
powershell -ExecutionPolicy Bypass -File deploy\windows\uninstall.ps1  # removes it
```

Check it: `Get-ScheduledTask -TaskName PerformanceMonitor | Get-ScheduledTaskInfo`
Logs: `logs\agent.log`.

Windows needs **no special permission** for screenshots, the click watcher,
reading the notification database or on-screen text (UI Automation) — the
installer runs the permission self-check and should report everything OK.

## Permissions (macOS only)

macOS cannot grant these silently — Apple requires the user to toggle them. The
macOS installer runs `--check-perms` (which also raises the Screen Recording
prompt), opens the Full Disk Access and Screen Recording panes, and prints the
exact `node` path to add. You can re-run the check any time with
`npm run check:perms` (or `npm run grant` to reopen the panes and print the path
again); a missing permission is also flagged at the top of the
dashboard.

- **Full Disk Access** — required for the notification collector; it never shows
  a prompt, so add the agent's `node` binary by hand in the opened pane.
- **Screen Recording** — required for screenshots and window titles.
- **Accessibility** — required for the on-screen-text collector; add the same
  `node` binary in the opened pane.

After granting, restart the agent: `launchctl kickstart -k gui/$(id -u)/ai.guardian.agent`.

## Alternative: OS-driven hourly sync (one-shot)

If you'd rather not keep a process resident, run the collectors from a timer and
sync separately. On Linux, a `--user` timer calling the one-shot modes:

`~/.config/systemd/user/guardian-sync.service`
```ini
[Service]
Type=oneshot
WorkingDirectory=/path/to/performance-monitor
ExecStart=/usr/bin/node /path/to/performance-monitor/src/index.js --sync-now
```
`~/.config/systemd/user/guardian-sync.timer`
```ini
[Unit]
Description=Hourly guardian sync
[Timer]
OnBootSec=2min
OnUnitActiveSec=1h
Persistent=true
[Install]
WantedBy=timers.target
```
```bash
systemctl --user enable --now guardian-sync.timer
```
`Persistent=true` means a sync missed while the machine was off runs at next
boot. Pair it with a separate collect timer (e.g. `--collect-now` every few
minutes). On macOS the equivalent is a launchd plist with `StartInterval`
instead of `KeepAlive`.
