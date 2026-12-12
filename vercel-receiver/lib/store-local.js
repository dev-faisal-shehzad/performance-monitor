// Local SQLite store — used by server.local.js (pm run server) to read the
// agent's own database directly. Same interface as store.js (Supabase).
import Database from "better-sqlite3";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

function agentDir() {
  // Try env override first, then ~/.performance-monitor
  if (process.env.PM_AGENT_DIR) return process.env.PM_AGENT_DIR;
  return join(homedir(), ".performance-monitor");
}

function openDb() {
  const dbPath = join(agentDir(), "data", "guardian.db");
  if (!existsSync(dbPath)) throw new Error(`Agent DB not found at ${dbPath}. Is the agent installed?`);
  return new Database(dbPath, { readonly: true, fileMustExist: true });
}

function agentConfig() {
  try {
    return JSON.parse(readFileSync(join(agentDir(), "config.json"), "utf8"));
  } catch { return {}; }
}

export async function upsertEvents() { return 0; }
export async function upsertDevice() {}

export async function getDevices() {
  const cfg = agentConfig();
  const db = openDb();
  try {
    const counts = db.prepare("SELECT COUNT(*) AS n FROM events WHERE synced_at IS NOT NULL").get();
    return [{
      device_id: cfg.deviceId || "local",
      label: cfg.deviceLabel || "This Machine",
      platform: process.platform,
      last_seen: new Date().toISOString(),
      event_count: counts?.n ?? 0,
    }];
  } finally { db.close(); }
}

export async function getEvents({ type, device, limit = 100, from, to } = {}) {
  const db = openDb();
  try {
    let sql = "SELECT uuid, type, captured_at, payload FROM events WHERE 1=1";
    const params = [];
    if (type) { sql += " AND type = ?"; params.push(type); }
    if (from) { sql += " AND captured_at >= ?"; params.push(from); }
    if (to)   { sql += " AND captured_at <= ?"; params.push(to); }
    sql += " ORDER BY captured_at DESC LIMIT ?";
    params.push(Math.min(Number(limit) || 100, 1000));
    const cfg = agentConfig();
    return db.prepare(sql).all(...params).map((r) => {
      const payload = typeof r.payload === "string" ? JSON.parse(r.payload || "{}") : (r.payload ?? {});
      return {
        uuid: r.uuid,
        device_id: cfg.deviceId || "local",
        type: r.type,
        captured_at: r.captured_at,
        received_at: r.captured_at,
        payload,
        asset_uuid: payload.assetUuid ?? null,
      };
    });
  } finally { db.close(); }
}

export async function getStats() {
  const db = openDb();
  try {
    const total = db.prepare("SELECT COUNT(*) AS n FROM events").get()?.n ?? 0;
    const byType = db.prepare("SELECT type, COUNT(*) AS n FROM events GROUP BY type").all()
      .map((r) => ({ type: r.type, n: r.n }));
    const screenshots = db.prepare("SELECT COUNT(*) AS n FROM assets WHERE kind='screenshot'").get()?.n ?? 0;
    const storageBytes = db.prepare("SELECT SUM(bytes) AS b FROM assets").get()?.b ?? 0;
    const lastRow = db.prepare("SELECT captured_at FROM events ORDER BY captured_at DESC LIMIT 1").get();
    const cfg = agentConfig();
    return {
      totalEvents: total,
      byType,
      devices: [{ device_id: cfg.deviceId || "local", n: total, last: lastRow?.captured_at }],
      screenshots,
      storageBytes: Number(storageBytes),
      lastReceived: lastRow?.captured_at ?? null,
    };
  } finally { db.close(); }
}

export async function saveAsset() { throw new Error("Read-only local store"); }

export async function getAssetFile(uuid) {
  const db = openDb();
  try {
    const row = db.prepare("SELECT path FROM assets WHERE uuid = ?").get(uuid);
    if (!row) return null;
    // path is relative to agentDir/data/screenshots or absolute
    const absPath = row.path.startsWith("/") ? row.path : join(agentDir(), row.path);
    if (!existsSync(absPath)) return null;
    const { readFileSync: rf } = await import("node:fs");
    const ext = absPath.split(".").pop().toLowerCase();
    const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "png" ? "image/png" : "application/octet-stream";
    return { buffer: rf(absPath), contentType: mime };
  } finally { db.close(); }
}

export async function deleteEvent() {}
export async function deleteEvents() {}
export async function deleteAllEvents() {}
export async function deleteAsset() {}
export async function enqueueCommand() {}
export async function pendingCommands() { return []; }
export async function ackCommand() {}
export async function getConfig() { return {}; }
export async function setConfig() {}
export async function deleteConfig() {}
