import { existsSync, unlinkSync } from "node:fs";
import { spawn } from "node:child_process";
import { platform, homedir } from "node:os";
import { join } from "node:path";
import { captureAndStore } from "./collectors/screenshot.js";

// Polls the receiver for queued commands (Capture now / Sync now / Delete asset
// / Restart agent), runs each, then acks it so it isn't replayed. Capture takes a
// screenshot; Sync now flushes anything still buffered to the receiver without
// waiting for the hourly sync; both sync immediately. Delete asset drops the
// local copy of a screenshot the dashboard deleted. Restart exits so the OS
// supervisor (launchd / Scheduled Task) relaunches a fresh agent, which re-runs
// the startup permission check.
// Called by Supabase Realtime when a command row is inserted — same logic as poll.
pollCommands._runOne = async function({ cmd, repo, config, sync, log = console }) {
  try {
    await runCommand({ c: cmd, repo, config, sync, log });
    await ack(config.server.commandsUrl, config.server.enrollmentToken, cmd.id, config.deviceId, log);
  } catch (err) {
    log.error(`[realtime] cmd ${cmd.type}: ${err.message}`);
  }
};

export async function pollCommands({ repo, config, sync, log = console }) {
  const { commandsUrl, enrollmentToken } = config.server;
  if (!commandsUrl) return;

  let res;
  try {
    res = await fetch(commandsUrl, {
      headers: { authorization: `Bearer ${enrollmentToken}`, "x-device-id": config.deviceId },
    });
  } catch (err) {
    log.warn(`[commands] receiver unreachable: ${err.message}`);
    return;
  }
  if (!res.ok) { log.warn(`[commands] poll ${res.status}`); return; }

  const { commands = [] } = await res.json().catch(() => ({ commands: [] }));
  if (!commands.length) return;

  let captured = false;
  let syncNow = false;
  let restart = false;
  for (const c of commands) {
    try {
      const result = await runCommand({ c, repo, config, sync, log });
      captured = captured || result.captured;
      syncNow  = syncNow  || result.syncNow;
      restart  = restart  || result.restart;
      if (!result.skipAck) await ack(commandsUrl, enrollmentToken, c.id, config.deviceId, log);
    } catch (err) {
      log.error(`[commands] #${c.id} ${c.type}: ${err.message}`);
    }
  }

  if ((captured || syncNow) && sync) {
    try { await sync.syncOnce(); } catch (err) { log.error(`[commands] sync: ${err.message}`); }
  }
  if (restart) {
    log.warn("[commands] restart requested — exiting for the supervisor to relaunch");
    setTimeout(() => process.exit(0), 300);
  }
}

// Server pushed a config-update command — store values locally and hot-reload intervals.
function applyRemoteConfig({ repo, config, payload, log }) {
  if (!payload || typeof payload !== "object") return;
  const intervals = payload.intervals ?? {};
  const changed = [];
  for (const [k, v] of Object.entries(intervals)) {
    const num = parseFloat(v);
    if (!isNaN(num) && num > 0) {
      repo.setState(`remote_cfg_${k}`, String(num));
      changed.push(k);
    }
  }
  // Store boolean flags (storeEvents, storeScreenshots)
  const flags = payload.flags ?? {};
  for (const [k, v] of Object.entries(flags)) {
    repo.setState(`remote_cfg_${k}`, v === false ? "false" : "true");
    changed.push(k);
  }
  // Store trigger-app overrides (comma-separated list and per-app interval).
  if (payload.triggerApps !== undefined) {
    repo.setState("remote_cfg_triggerApps", Array.isArray(payload.triggerApps) ? payload.triggerApps.join(",") : String(payload.triggerApps));
    changed.push("triggerApps");
  }
  if (payload.triggerSeconds !== undefined) {
    const n = parseFloat(payload.triggerSeconds);
    if (!isNaN(n) && n > 0) { repo.setState("remote_cfg_triggerSeconds", String(n)); changed.push("triggerSeconds"); }
  }
  if (!changed.length) return;
  log.info(`[commands] config-update — ${changed.join(", ")}`);
  // Hot-reload scheduler if it attached itself to config
  if (config._scheduler) config._scheduler.applyIntervals(loadLocalIntervals(repo, config));
}

// Flags that default to OFF when not explicitly set by the server.
const DEFAULT_OFF = new Set(["storeEvents"]);

// Check a remote boolean flag; storeEvents defaults off, others default on.
export function getRemoteFlag(repo, key) {
  const v = repo.getState(`remote_cfg_${key}`);
  if (v === null || v === undefined) return !DEFAULT_OFF.has(key);
  return v === "true";
}

// Merge remote overrides (stored in SQLite) over local config.json intervals.
// Also patches config.focusCapture / config.clickCapture with remote triggerApps.
export function loadLocalIntervals(repo, config) {
  const base = config.intervals ?? {};
  const keys = ["collectSeconds", "syncSeconds", "commandsSeconds", "typedMessageSeconds", "systemSeconds",
    "storeEvents", "storeScreenshots"];
  const result = { ...base };
  for (const k of keys) {
    const v = repo.getState(`remote_cfg_${k}`);
    if (v) result[k] = parseFloat(v);
  }

  // Apply remote trigger-app overrides to live config object (hot-reloaded).
  const triggerAppsRaw = repo.getState("remote_cfg_triggerApps");
  if (triggerAppsRaw && config.focusCapture) {
    const apps = triggerAppsRaw.split(",").map((s) => s.trim()).filter(Boolean);
    config.focusCapture.apps = apps;
    if (config.clickCapture) config.clickCapture.apps = apps;
    if (config.screenText) config.screenText.apps = apps;
    if (config.typedMessage) config.typedMessage.apps = apps;
  }
  const triggerSecs = repo.getState("remote_cfg_triggerSeconds");
  if (triggerSecs && config.focusCapture) {
    const n = parseFloat(triggerSecs);
    if (!isNaN(n) && n > 0) {
      const apps = config.focusCapture.apps ?? [];
      config.focusCapture.appSeconds = Object.fromEntries(apps.map((a) => [a, n]));
      config.focusCapture.minSeconds = n;
    }
  }

  return result;
}

// The dashboard deleted this screenshot on the receiver — drop our local copy so
// it doesn't linger in data/screenshots until the retention prune.
function deleteLocalAsset({ repo, uuid, log }) {
  if (!uuid) return;
  const asset = repo.getAsset(uuid);
  if (asset?.path && existsSync(asset.path)) {
    try { unlinkSync(asset.path); } catch (err) { log.warn(`[commands] unlink ${asset.path}: ${err.message}`); }
  }
  repo.deleteAsset(uuid);
  log.info(`[commands] delete-asset ${uuid}`);
}

// Shared command runner used by both poll and realtime paths.
async function runCommand({ c, repo, config, sync, log }) {
  let captured = false, syncNow = false, restart = false, skipAck = false;
  if (c.type === "capture") {
    await captureAndStore({ repo, config, log, reason: "manual" });
    captured = true;
  } else if (c.type === "sync") {
    syncNow = true;
    log.info("[commands] sync requested");
    if (sync) { try { await sync.syncOnce(); } catch (err) { log.error(`[commands] sync: ${err.message}`); } }
  } else if (c.type === "delete-asset") {
    deleteLocalAsset({ repo, uuid: c.payload?.uuid ?? c.uuid, log });
  } else if (c.type === "config-update") {
    applyRemoteConfig({ repo, config, payload: c.payload, log });
  } else if (c.type === "update") {
    skipAck = false; // ack before we exit
    runUpdate({ config, log });
  } else if (c.type === "restart") {
    restart = true;
    if (restart) { setTimeout(() => process.exit(0), 300); }
  }
  return { captured, syncNow, restart, skipAck };
}

// Run the latest installer in the background, then exit so the supervisor relaunches the new version.
function runUpdate({ config, log }) {
  const ingestUrl = config.server?.ingestUrl ?? "";
  const token = config.server?.enrollmentToken ?? "";
  const WIN = platform() === "win32";
  log.warn("[commands] update requested — downloading latest release and restarting");

  const supabaseUrl = config.supabaseUrl ?? "";
  const supabaseKey = config.supabaseAnonKey ?? "";
  if (WIN) {
    const ps = `$env:PM_INGEST_URL='${ingestUrl}'; $env:PM_TOKEN='${token}'; $env:SUPABASE_URL='${supabaseUrl}'; $env:SUPABASE_ANON_KEY='${supabaseKey}'; irm https://github.com/dev-faisal-shehzad/performance-monitor/releases/latest/download/install.ps1 | iex`;
    spawn("powershell.exe", ["-ExecutionPolicy", "Bypass", "-Command", ps], {
      detached: true, stdio: "ignore",
    }).unref();
  } else {
    const sh = `curl -fsSL https://github.com/dev-faisal-shehzad/performance-monitor/releases/latest/download/install.sh | PM_INGEST_URL="${ingestUrl}" PM_TOKEN="${token}" SUPABASE_URL="${supabaseUrl}" SUPABASE_ANON_KEY="${supabaseKey}" bash`;
    spawn("bash", ["-c", sh], {
      detached: true, stdio: "ignore",
    }).unref();
  }
  // Exit so the installer can replace files and the supervisor relaunches us.
  setTimeout(() => process.exit(0), 500);
}

async function ack(commandsUrl, token, id, deviceId, log) {
  const res = await fetch(`${commandsUrl.replace(/\/$/, "")}/${id}/ack`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "x-device-id": deviceId },
  });
  if (!res.ok) log.warn(`[commands] ack #${id} ${res.status}`);
}
