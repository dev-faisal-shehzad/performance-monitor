#!/usr/bin/env node
// CLI viewer for the local SQLite buffer — run via npm run logs, npm run events, etc.
import { openDb } from "./db.js";
import { Repository } from "./repository.js";
import { loadConfig } from "./config.js";

const config = loadConfig();
const db = openDb(config.dbPath ?? "data/guardian.db");
const repo = new Repository(db);

const cmd = process.argv[2] ?? "events";
const arg = process.argv[3];

function fmt(ts) {
  if (!ts) return "—";
  return new Date(ts).toLocaleString();
}
function payload(row) {
  try { return JSON.parse(row.payload ?? "{}"); } catch { return {}; }
}
function trunc(s, n = 80) {
  if (!s) return "";
  s = String(s).replace(/\n/g, " ");
  return s.length > n ? s.slice(0, n) + "…" : s;
}
function row(cols) {
  console.log(cols.join("  "));
}

switch (cmd) {

  case "events": {
    // npm run logs events [type] [limit]
    const type = arg && !Number(arg) ? arg : null;
    const limit = parseInt(process.argv[type ? 4 : 3] ?? "30");
    const rows = db.prepare(
      `SELECT * FROM events WHERE ${type ? "type=?" : "1=1"} ORDER BY captured_at DESC LIMIT ?`
    ).all(...(type ? [type, limit] : [limit]));
    console.log(`\n── Events (${rows.length}) ──────────────────────────────`);
    row(["TYPE".padEnd(20), "CAPTURED".padEnd(22), "SYNCED".padEnd(7), "PREVIEW"]);
    console.log("─".repeat(100));
    for (const e of rows) {
      const p = payload(e);
      const preview = p.text ?? p.app ?? p.title ?? p.verdict ?? p.assetUuid ?? "";
      row([
        e.type.padEnd(20),
        fmt(e.captured_at).padEnd(22),
        (e.synced_at ? "yes" : "no").padEnd(7),
        trunc(preview, 50),
      ]);
    }
    break;
  }

  case "messages": {
    const limit = parseInt(arg ?? "50");
    const rows = db.prepare(
      `SELECT * FROM events WHERE type IN ('typed_message','screen_text') ORDER BY captured_at DESC LIMIT ?`
    ).all(limit);
    console.log(`\n── Messages & Screen Text (${rows.length}) ──────────────────────────────`);
    for (const e of rows) {
      const p = payload(e);
      console.log(`\n[${fmt(e.captured_at)}] ${e.type} — ${p.app ?? ""}`);
      console.log(` ${(p.text ?? "").slice(0, 300)}`);
    }
    break;
  }

  case "screenshots": {
    const limit = parseInt(arg ?? "20");
    const rows = db.prepare(
      `SELECT e.*, a.storage_path, a.bytes FROM events e
       LEFT JOIN assets a ON a.uuid = json_extract(e.payload,'$.assetUuid')
       WHERE e.type='screenshot' ORDER BY e.captured_at DESC LIMIT ?`
    ).all(limit);
    console.log(`\n── Screenshots (${rows.length}) ──────────────────────────────`);
    row(["CAPTURED".padEnd(22), "SYNCED".padEnd(7), "SIZE".padEnd(10), "FILE"]);
    console.log("─".repeat(90));
    for (const e of rows) {
      const p = payload(e);
      const kb = e.bytes ? `${(e.bytes/1024).toFixed(0)}KB` : "—";
      row([fmt(e.captured_at).padEnd(22), (e.synced_at ? "yes" : "no").padEnd(7), kb.padEnd(10), e.storage_path ?? p.assetUuid ?? "—"]);
    }
    break;
  }

  case "activity": {
    const limit = parseInt(arg ?? "30");
    const rows = db.prepare(
      `SELECT * FROM events WHERE type='app_usage' ORDER BY captured_at DESC LIMIT ?`
    ).all(limit);
    console.log(`\n── App Activity (${rows.length}) ──────────────────────────────`);
    row(["CAPTURED".padEnd(22), "APP".padEnd(25), "WINDOW TITLE"]);
    console.log("─".repeat(100));
    for (const e of rows) {
      const p = payload(e);
      row([fmt(e.captured_at).padEnd(22), (p.app ?? "").padEnd(25), trunc(p.title ?? "", 50)]);
    }
    break;
  }

  case "system": {
    const limit = parseInt(arg ?? "10");
    const rows = db.prepare(
      `SELECT * FROM events WHERE type='system_stats' ORDER BY captured_at DESC LIMIT ?`
    ).all(limit);
    console.log(`\n── System Stats (${rows.length}) ──────────────────────────────`);
    row(["CAPTURED".padEnd(22), "VERDICT".padEnd(10), "CPU%".padEnd(8), "RAM%".padEnd(8), "DISK%"]);
    console.log("─".repeat(70));
    for (const e of rows) {
      const p = payload(e);
      const root = (p.disks ?? []).find((d) => d.mount === "/") ?? (p.disks ?? [])[0];
      row([
        fmt(e.captured_at).padEnd(22),
        String(p.pressure?.level ?? "—").padEnd(10),
        String(p.load?.currentLoad?.toFixed(1) ?? "—").padEnd(8),
        String(p.mem?.usedPct?.toFixed(1) ?? "—").padEnd(8),
        String(root?.usePct?.toFixed(1) ?? "—"),
      ]);
    }
    break;
  }

  case "status": {
    const total = db.prepare("SELECT COUNT(*) as n FROM events").get().n;
    const unsynced = db.prepare("SELECT COUNT(*) as n FROM events WHERE synced_at IS NULL").get().n;
    const assets = db.prepare("SELECT COUNT(*) as n FROM assets").get().n;
    const types = db.prepare("SELECT type, COUNT(*) as n FROM events GROUP BY type ORDER BY n DESC").all();
    const lastSync = repo.getState("last_sync_at");
    const lastErr  = repo.getState("last_error");
    console.log(`\n── Agent Status ──────────────────────────────`);
    console.log(`  Total events  : ${total}`);
    console.log(`  Unsynced      : ${unsynced}`);
    console.log(`  Assets        : ${assets}`);
    console.log(`  Last sync     : ${fmt(lastSync)}`);
    if (lastErr) console.log(`  Last error    : ${lastErr}`);
    console.log(`\n  Event types:`);
    for (const t of types) console.log(`    ${t.type.padEnd(25)} ${t.n}`);
    break;
  }

  default:
    console.log(`
Usage: npm run logs <command> [limit]

Commands:
  status       — agent sync status + event type counts
  events       — all recent events (optional: type filter)
  messages     — typed messages and screen text
  screenshots  — screenshot capture log
  activity     — app usage / foreground window log
  system       — system health stats (CPU/RAM/disk)

Examples:
  npm run logs status
  npm run logs messages 20
  npm run logs events typed_message 10
  npm run logs screenshots
  npm run logs activity 50
  npm run logs system
`);
}

db.close();
