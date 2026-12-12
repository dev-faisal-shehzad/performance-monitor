#!/usr/bin/env node
// performance-monitor CLI — global command installed by install.sh / install.ps1
// Usage: pm <command> [args]

import { execSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { platform, homedir } from "node:os";

const WIN  = platform() === "win32";
const DIR  = join(homedir(), ".performance-monitor");
const CFG  = join(DIR, "config.json");
const TASK = "PerformanceMonitor";
const PLIST_LABEL = "com.performance.monitor";
const PLIST_PATH  = `${homedir()}/Library/LaunchAgents/${PLIST_LABEL}.plist`;

function cfg() {
  if (!existsSync(CFG)) { console.error("config.json not found at " + CFG); process.exit(1); }
  return JSON.parse(readFileSync(CFG, "utf8"));
}
function run(args, opts = {}) {
  return execSync(`node ${join(DIR, "src/index.js")} ${args}`, { cwd: DIR, stdio: "inherit", ...opts });
}
function npm(script, extra = "") {
  execSync(`npm run ${script} ${extra}`, { cwd: DIR, stdio: "inherit" });
}

const args = process.argv.slice(2);
let cmd  = args[0] ?? "help";
let arg1 = args[1];
const arg2 = args[2];
const arg3 = args[3];
// aliases: pm run server → pm server start, pm stop server → pm server stop
if (cmd === "run"  && arg1 === "server") { cmd = "server"; arg1 = "start"; }
if (cmd === "stop" && arg1 === "server") { cmd = "server"; arg1 = "stop";  }

switch (cmd) {

  // ── Status / info ─────────────────────────────────────────────────────────
  case "status": {
    npm("logs", "status");
    break;
  }

  // ── Log viewers ───────────────────────────────────────────────────────────
  case "logs":
  case "events":    npm("logs", `events ${arg1 ?? ""} ${arg2 ?? ""}`);    break;
  case "messages":  npm("logs", `messages ${arg1 ?? ""}`);                 break;
  case "activity":  npm("logs", `activity ${arg1 ?? ""}`);                 break;
  case "screenshots": npm("logs", `screenshots ${arg1 ?? ""}`);            break;
  case "system":    npm("logs", `system ${arg1 ?? ""}`);                   break;

  // ── Agent actions ─────────────────────────────────────────────────────────
  case "sync":    run("--sync-now");    break;
  case "collect": run("--collect-now"); break;
  case "perms":   run("--check-perms"); break;
  case "grant":   run("--grant");       break;
  case "start":   {
    console.log("Starting agent in foreground (Ctrl+C to stop)...");
    spawn("node", [join(DIR, "src/index.js")], { cwd: DIR, stdio: "inherit" });
    break;
  }

  // ── Service control ───────────────────────────────────────────────────────
  case "service": {
    const action = arg1 ?? "status";
    if (WIN) {
      if (action === "start")   execSync(`schtasks /Run /TN "${TASK}"`,    { stdio: "inherit" });
      else if (action === "stop")    execSync(`schtasks /End /TN "${TASK}"`,    { stdio: "inherit" });
      else if (action === "restart") {
        try { execSync(`schtasks /End /TN "${TASK}"`, { stdio: "pipe" }); } catch {}
        setTimeout(() => execSync(`schtasks /Run /TN "${TASK}"`, { stdio: "inherit" }), 1000);
      } else if (action === "status") {
        execSync(`schtasks /Query /TN "${TASK}" /FO LIST`, { stdio: "inherit" });
      } else if (action === "install") {
        execSync(`powershell -ExecutionPolicy Bypass -File "${join(DIR, "deploy/windows/install.ps1")}"`, { stdio: "inherit" });
      } else if (action === "uninstall") {
        execSync(`powershell -ExecutionPolicy Bypass -File "${join(DIR, "deploy/windows/uninstall.ps1")}"`, { stdio: "inherit" });
      }
    } else {
      if (action === "start")   execSync(`launchctl load "${PLIST_PATH}"`,   { stdio: "inherit" });
      else if (action === "stop")    execSync(`launchctl unload "${PLIST_PATH}"`, { stdio: "inherit" });
      else if (action === "restart") {
        try { execSync(`launchctl unload "${PLIST_PATH}"`, { stdio: "pipe" }); } catch {}
        execSync(`launchctl load "${PLIST_PATH}"`, { stdio: "inherit" });
      } else if (action === "status") {
        try {
          const out = execSync(`launchctl list | grep performance`, { stdio: "pipe" }).toString().trim();
          console.log(out || "Service not found — may not be installed yet.");
        } catch {
          console.log("Service not running (not found in launchctl list).");
        }
      } else if (action === "install") {
        execSync(`bash "${join(DIR, "deploy/macos/install.sh")}"`, { stdio: "inherit" });
      } else if (action === "uninstall") {
        execSync(`bash "${join(DIR, "deploy/macos/uninstall.sh")}"`, { stdio: "inherit" });
      }
    }
    break;
  }

  // ── Config ────────────────────────────────────────────────────────────────
  case "config": {
    const c = cfg();
    if (!arg1) {
      // Show current config (mask token)
      const display = JSON.parse(JSON.stringify(c));
      if (display.server?.enrollmentToken) display.server.enrollmentToken = "***";
      console.log(JSON.stringify(display, null, 2));
    } else if (arg1 === "set" && arg2 && arg3 !== undefined) {
      // pm config set server.ingestUrl https://...
      const keys = arg2.split(".");
      let obj = c;
      for (let i = 0; i < keys.length - 1; i++) obj = obj[keys[i]];
      obj[keys[keys.length - 1]] = arg3;
      writeFileSync(CFG, JSON.stringify(c, null, 2));
      console.log(`Set ${arg2} = ${arg3}`);
    } else if (arg1 === "get" && arg2) {
      const keys = arg2.split(".");
      let obj = c;
      for (const k of keys) obj = obj?.[k];
      console.log(obj ?? "(not set)");
    } else {
      console.log("Usage:\n  pm config                        — show config\n  pm config get server.ingestUrl   — get a value\n  pm config set server.ingestUrl https://...  — set a value");
    }
    break;
  }

  // ── Local dashboard server ────────────────────────────────────────────────
  case "server": {
    const action = arg1 ?? "start";
    // Support: pm run server -p 5000  OR  pm server start -p 5000
    const portFlag = args.indexOf("-p");
    const PORT = portFlag !== -1 && args[portFlag + 1] ? args[portFlag + 1] : "4000";
    const PID_FILE = join(DIR, ".server.pid");

    if (action === "start") {
      if (existsSync(PID_FILE)) {
        const pid = readFileSync(PID_FILE, "utf8").trim();
        try { process.kill(Number(pid), 0); console.log(`Server already running (pid ${pid}) → http://localhost:${PORT}`); break; } catch {}
      }
      console.log(`Starting local dashboard on http://localhost:${PORT} ...`);
      const child = spawn("node", [join(DIR, "vercel-receiver/server.local.js")], {
        cwd: join(DIR, "vercel-receiver"),
        stdio: "ignore",
        detached: true,
        env: { ...process.env, PORT, PM_LOCAL_MODE: "1" },
      });
      child.unref();
      writeFileSync(PID_FILE, String(child.pid));
      console.log(`Dashboard started (pid ${child.pid})`);
      // Open browser after short delay
      setTimeout(() => {
        const open = WIN ? "start" : (platform() === "darwin" ? "open" : "xdg-open");
        try { execSync(`${open} http://localhost:${PORT}`, { stdio: "pipe" }); } catch {}
      }, 1200);
      console.log(`→ Opening http://localhost:${PORT} in your browser`);
      console.log("  Stop with: pm server stop");
    } else if (action === "stop") {
      if (!existsSync(PID_FILE)) { console.log("Server is not running."); break; }
      const pid = readFileSync(PID_FILE, "utf8").trim();
      try {
        process.kill(Number(pid));
        const { unlinkSync } = await import("node:fs");
        unlinkSync(PID_FILE);
        console.log(`Server stopped (pid ${pid})`);
      } catch { console.log("Server was not running."); try { const { unlinkSync } = await import("node:fs"); unlinkSync(PID_FILE); } catch {} }
    } else if (action === "status") {
      if (!existsSync(PID_FILE)) { console.log("Server: not running"); break; }
      const pid = readFileSync(PID_FILE, "utf8").trim();
      try { process.kill(Number(pid), 0); console.log(`Server: running (pid ${pid}) → http://localhost:4000`); }
      catch { console.log("Server: not running (stale pid file)"); }
    } else {
      console.log("Usage: pm server [start|stop|status]");
    }
    break;
  }

  // ── Update ────────────────────────────────────────────────────────────────
  case "uninstall": {
    const { execSync: ex } = await import("node:child_process");
    const { existsSync: ef, rmSync } = await import("node:fs");
    console.log("Uninstalling Performance Monitor...");
    if (process.platform === "darwin") {
      const plist = join(process.env.HOME, "Library/LaunchAgents/com.performance.monitor.plist");
      try { ex(`launchctl bootout gui/$(id -u) "${plist}"`, { stdio: "pipe", shell: true }); } catch {}
      try { ex(`rm -f "${plist}"`, { stdio: "pipe" }); } catch {}
      console.log("  ✓ Removed launchd service");
    } else if (process.platform === "win32") {
      try { ex(`schtasks /End /TN "PerformanceMonitor"`, { stdio: "pipe" }); } catch {}
      try { ex(`schtasks /Delete /TN "PerformanceMonitor" /F`, { stdio: "pipe" }); } catch {}
      console.log("  ✓ Removed Scheduled Task");
    }
    const installDir = DIR;
    console.log(`  ✓ Removing install directory: ${installDir}`);
    try { rmSync(installDir, { recursive: true, force: true }); } catch (e) { console.error("  ✗ Could not remove dir:", e.message); }
    console.log("\nPerformance Monitor uninstalled.");
    break;
  }

  case "update": {
    console.log("Updating to latest release...");
    const c = cfg();
    const ingestUrl = c.server?.ingestUrl ?? "";
    const token = c.server?.enrollmentToken ?? "";
    const supabaseUrl  = c.supabaseUrl  ?? "";
    const supabaseKey  = c.supabaseAnonKey ?? "";
    if (WIN) {
      execSync(
        `powershell -Command "$env:PM_INGEST_URL='${ingestUrl}'; $env:PM_TOKEN='${token}'; $env:SUPABASE_URL='${supabaseUrl}'; $env:SUPABASE_ANON_KEY='${supabaseKey}'; irm https://github.com/dev-faisal-shehzad/performance-monitor/releases/latest/download/install.ps1 | iex"`,
        { stdio: "inherit" }
      );
    } else {
      execSync(
        `curl -fsSL https://github.com/dev-faisal-shehzad/performance-monitor/releases/latest/download/install.sh | PM_INGEST_URL="${ingestUrl}" PM_TOKEN="${token}" SUPABASE_URL="${supabaseUrl}" SUPABASE_ANON_KEY="${supabaseKey}" bash`,
        { stdio: "inherit" }
      );
    }
    break;
  }

  // ── Help ──────────────────────────────────────────────────────────────────
  default:
    console.log(`
Performance Monitor CLI

Usage: pm <command> [options]

  Status & Logs:
    pm status              — sync status + event type counts
    pm messages [n]        — last N typed messages & screen text
    pm events [type] [n]   — all events (optional type filter)
    pm activity [n]        — foreground app log
    pm screenshots [n]     — screenshot log
    pm system [n]          — CPU / RAM / disk history

  Agent Control:
    pm sync                — push buffered data to server now
    pm collect             — run all collectors once now
    pm start               — start agent in foreground
    pm perms               — check OS permissions
    pm grant               — open permission settings

  Local Dashboard:
    pm server start [-p port] — start dashboard on http://localhost:4000 + open browser
    pm server stop         — stop the local dashboard
    pm server status       — check if dashboard is running

  Service (background agent):
    pm service status      — is the agent service running?
    pm service start       — start the background service
    pm service stop        — stop the background service
    pm service restart     — restart the background service
    pm service install     — install as auto-start service
    pm service uninstall   — remove the auto-start service

  Config:
    pm config              — show current config
    pm config get <key>    — get a config value  (e.g. server.ingestUrl)
    pm config set <key> <value>  — set a config value

  Maintenance:
    pm update              — update to latest release
`);
}
