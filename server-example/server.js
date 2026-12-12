// Example ingest server + local dashboard for performance-monitor.
// Writes: events upsert by uuid; asset files (screenshots) stored by uuid.
// Reads: a dashboard at / with stats, recent activity, and screenshot thumbnails.
// For local/testing use — add real auth before exposing it.
import { createServer } from "node:http";
import { mkdirSync, writeFileSync, existsSync, readFileSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, extname } from "node:path";
import { networkInterfaces, hostname } from "node:os";
import Database from "better-sqlite3";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 4000;
const TOKEN = process.env.GUARDIAN_TOKEN || "PASTE-A-LONG-RANDOM-TOKEN-HERE";
const UPLOADS = join(__dirname, "uploads");
const PUBLIC = join(__dirname, "public");
mkdirSync(UPLOADS, { recursive: true });

const db = new Database(join(__dirname, "server.db"));
db.pragma("journal_mode = WAL");
db.exec(`CREATE TABLE IF NOT EXISTS events (
  uuid TEXT PRIMARY KEY,
  device_id TEXT, type TEXT, captured_at TEXT, payload TEXT, received_at TEXT
);`);
db.exec(`CREATE TABLE IF NOT EXISTS assets (
  uuid TEXT PRIMARY KEY,
  device_id TEXT, kind TEXT, sha256 TEXT, bytes INTEGER, path TEXT, received_at TEXT
);`);
const upsertEvent = db.prepare(
  `INSERT INTO events (uuid, device_id, type, captured_at, payload, received_at)
   VALUES (@uuid, @device_id, @type, @captured_at, @payload, @received_at)
   ON CONFLICT(uuid) DO NOTHING`
);
const upsertAsset = db.prepare(
  `INSERT INTO assets (uuid, device_id, kind, sha256, bytes, path, received_at)
   VALUES (@uuid, @device_id, @kind, @sha256, @bytes, @path, @received_at)
   ON CONFLICT(uuid) DO NOTHING`
);

// Command queue: the dashboard enqueues (Capture now / Restart agent), the agent
// polls, runs, and acks. Kept small — this is a demo receiver.
db.exec(`CREATE TABLE IF NOT EXISTS commands (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT, type TEXT, status TEXT DEFAULT 'pending',
  payload TEXT, created_at TEXT, acked_at TEXT
);`);
// Older DBs predate the payload column (used by delete-asset).
try { db.exec(`ALTER TABLE commands ADD COLUMN payload TEXT`); } catch { /* already present */ }
const COMMAND_TYPES = new Set(["capture", "sync", "restart", "delete-asset"]);
const insertCommand = db.prepare(
  `INSERT INTO commands (device_id, type, payload, status, created_at)
   VALUES (@device_id, @type, @payload, 'pending', @created_at)`
);
const pendingCommands = db.prepare(
  `SELECT id, type, payload FROM commands
   WHERE status = 'pending' AND (device_id IS NULL OR device_id = '' OR device_id = @device_id)
   ORDER BY id ASC`
);
const ackCommand = db.prepare(
  `UPDATE commands SET status = 'acked', acked_at = @acked_at WHERE id = @id`
);

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });

const authed = (req) => req.headers.authorization === `Bearer ${TOKEN}`;
const json = (res, code, obj) =>
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(obj));

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".mp4": "video/mp4" };

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const path = url.pathname;

  // --- WRITE endpoints (token-protected) ---
  if (req.method === "POST" && path.startsWith("/api/v1/ingest")) {
    if (!authed(req)) return res.writeHead(401).end("unauthorized");
    try {
      const { deviceId, events = [] } = JSON.parse((await readBody(req)).toString("utf8"));
      const now = new Date().toISOString();
      db.transaction((rows) => {
        for (const e of rows)
          upsertEvent.run({ uuid: e.uuid, device_id: deviceId, type: e.type,
            captured_at: e.capturedAt, payload: JSON.stringify(e.payload), received_at: now });
      })(events);
      console.info(`[server] ${deviceId}: ${events.length} events`);
      return json(res, 200, { ok: true, received: events.length });
    } catch (err) {
      return res.writeHead(400).end(err.message);
    }
  }
  if (req.method === "PUT" && path.startsWith("/api/v1/assets/")) {
    if (!authed(req)) return res.writeHead(401).end("unauthorized");
    try {
      const uuid = decodeURIComponent(path.split("/").pop());
      const bytes = await readBody(req);
      const deviceId = req.headers["x-device-id"] || "unknown";
      const ext = (req.headers["content-type"] || "").includes("jpeg") ? "jpg"
        : (req.headers["content-type"] || "").includes("mp4") ? "mp4" : "bin";
      const file = join(UPLOADS, `${deviceId}-${uuid}.${ext}`);
      if (!existsSync(file)) writeFileSync(file, bytes);
      upsertAsset.run({ uuid, device_id: deviceId, kind: req.headers["x-kind"] || "screenshot",
        sha256: req.headers["x-sha256"] || "", bytes: bytes.length, path: file,
        received_at: new Date().toISOString() });
      console.info(`[server] ${deviceId}: asset ${uuid} (${bytes.length} bytes)`);
      return json(res, 200, { ok: true, uuid });
    } catch (err) {
      return res.writeHead(400).end(err.message);
    }
  }

  // Agent polls for queued commands, runs them, then acks each.
  if (req.method === "GET" && path === "/api/v1/commands") {
    if (!authed(req)) return res.writeHead(401).end("unauthorized");
    const deviceId = req.headers["x-device-id"] || "";
    const rows = pendingCommands.all({ device_id: deviceId });
    return json(res, 200, {
      commands: rows.map((c) => ({ id: c.id, type: c.type, payload: c.payload ? JSON.parse(c.payload) : null })),
    });
  }
  if (req.method === "POST" && /^\/api\/v1\/commands\/\d+\/ack$/.test(path)) {
    if (!authed(req)) return res.writeHead(401).end("unauthorized");
    const id = Number(path.split("/")[4]);
    ackCommand.run({ id, acked_at: new Date().toISOString() });
    return json(res, 200, { ok: true, id });
  }

  // --- READ endpoints (dashboard; open on localhost) ---
  if (req.method === "GET" && path === "/api/stats") {
    const byType = db.prepare(`SELECT type, COUNT(*) n FROM events GROUP BY type ORDER BY n DESC`).all();
    const devices = db.prepare(`SELECT device_id, COUNT(*) n, MAX(received_at) last FROM events GROUP BY device_id`).all();
    const totals = db.prepare(`SELECT COUNT(*) events FROM events`).get();
    const assets = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(bytes),0) bytes FROM assets`).get();
    const last = db.prepare(`SELECT MAX(received_at) t FROM events`).get();
    return json(res, 200, {
      totalEvents: totals.events, byType, devices,
      screenshots: assets.n, storageBytes: assets.bytes, lastReceived: last.t,
    });
  }
  if (req.method === "GET" && path === "/api/events") {
    const limit = Math.min(Number(url.searchParams.get("limit")) || 100, 500);
    const type = url.searchParams.get("type");
    const rows = db.prepare(
      `SELECT e.uuid, e.device_id, e.type, e.captured_at, e.payload, e.received_at,
              a.uuid AS asset_uuid
       FROM events e
       LEFT JOIN assets a ON a.uuid = json_extract(e.payload, '$.assetUuid')
       ${type ? "WHERE e.type = @type" : ""}
       ORDER BY e.received_at DESC, e.rowid DESC LIMIT @limit`
    ).all(type ? { type, limit } : { limit });
    return json(res, 200, rows.map((r) => ({ ...r, payload: JSON.parse(r.payload) })));
  }
  if (req.method === "GET" && path.startsWith("/assets/img/")) {
    const uuid = decodeURIComponent(path.split("/").pop());
    const row = db.prepare(`SELECT path FROM assets WHERE uuid = ?`).get(uuid);
    if (!row || !existsSync(row.path)) return res.writeHead(404).end();
    // Assets are immutable (keyed by uuid) — safe to cache hard.
    return res.writeHead(200, { "content-type": MIME[extname(row.path)] || "application/octet-stream",
      "cache-control": "public, max-age=86400, immutable" })
      .end(readFileSync(row.path));
  }

  // Dashboard enqueues a command for the agent (open on localhost, like the reads).
  if (req.method === "POST" && path === "/api/command") {
    try {
      const { type, deviceId } = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      if (!COMMAND_TYPES.has(type)) return json(res, 400, { ok: false, error: "unknown command" });
      const info = insertCommand.run({ device_id: deviceId || null, type, payload: null, created_at: new Date().toISOString() });
      console.info(`[server] queued command ${type} (#${info.lastInsertRowid})`);
      return json(res, 200, { ok: true, id: info.lastInsertRowid, type });
    } catch (err) {
      return res.writeHead(400).end(err.message);
    }
  }

  // Delete a screenshot: removes the file, the asset row and its event, then
  // tells the owning device to drop its local copy in data/screenshots.
  if (req.method === "DELETE" && path.startsWith("/api/assets/")) {
    const uuid = decodeURIComponent(path.split("/").pop());
    const row = db.prepare(`SELECT path, device_id FROM assets WHERE uuid = ?`).get(uuid);
    if (row?.path) { try { unlinkSync(row.path); } catch {} }
    db.prepare(`DELETE FROM assets WHERE uuid = ?`).run(uuid);
    db.prepare(`DELETE FROM events WHERE json_extract(payload, '$.assetUuid') = ?`).run(uuid);
    if (row?.device_id) {
      insertCommand.run({ device_id: row.device_id, type: "delete-asset",
        payload: JSON.stringify({ uuid }), created_at: new Date().toISOString() });
    }
    console.info(`[server] deleted asset ${uuid}`);
    return json(res, 200, { ok: true, uuid });
  }

  // --- static dashboard ---
  // no-store so edits to the dashboard HTML/JS show on refresh without a server
  // restart and without a stale browser cache.
  if (req.method === "GET") {
    const file = path === "/" ? "index.html"
      : path === "/information" ? "information.html"
      : path === "/screenshots" ? "screenshots.html"
      : path === "/text" ? "text.html"
      : path.replace(/^\/+/, "");
    const abs = join(PUBLIC, file);
    if (abs.startsWith(PUBLIC) && existsSync(abs)) {
      return res.writeHead(200, { "content-type": MIME[extname(abs)] || "text/plain",
        "cache-control": "no-store" })
        .end(readFileSync(abs));
    }
  }

  res.writeHead(404).end();
}).listen(PORT, () => {
  // Print every address the other laptop can reach this receiver at, so you can
  // paste one into the Windows agent's config.json (server.ingestUrl). The
  // <name>.local address is the stable one — it survives the Mac's IP changing.
  const lan = Object.values(networkInterfaces()).flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal).map((i) => i.address);
  const base = hostname().replace(/\.local$/i, ""); // macOS hostname() already ends in .local
  const hosts = [`${base}.local`, ...lan];
  console.info(`[server] receiver + dashboard listening on port ${PORT}`);
  console.info(`[server] dashboard:  http://localhost:${PORT}`);
  console.info(`[server] point the other laptop's ingestUrl at one of:`);
  for (const h of hosts) console.info(`           http://${h}:${PORT}/api/v1/ingest`);
});
