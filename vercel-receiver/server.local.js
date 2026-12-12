// Run the receiver locally (same Express app Vercel serves), for testing before
// deploy. Reads a local .env if present. On Vercel this file is unused.

// Use local SQLite instead of Supabase when running via pm run server
process.env.PM_LOCAL_MODE = "1";

// Node 20 lacks native WebSocket; set the global before Supabase is imported.
import { WebSocket } from "ws";
if (!globalThis.WebSocket) globalThis.WebSocket = WebSocket;

import express from "express";
import { readFileSync, existsSync } from "node:fs";
import { createApp } from "./app.js";

// Tiny .env loader (no dependency).
if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const PORT = process.env.PORT || 4000;
const app = createApp();

// Local-only endpoints: proxy commands directly to pm CLI
function runPm(args, res) {
  import("node:child_process").then(({ execFile }) => {
    const pmBin = process.env.PM_BIN || "pm";
    execFile(pmBin, args, { timeout: 60000 }, (err, stdout, stderr) => {
      if (err) return res.status(500).json({ ok: false, error: err.message, stderr });
      res.json({ ok: true, output: stdout || "Done." });
    });
  });
}
app.post("/api/local/sync",    (_req, res) => runPm(["sync"],    res));
app.post("/api/local/collect", (_req, res) => runPm(["collect"], res));

// Override /api/command in local mode to run pm commands directly
app.post("/api/command", express.json(), (req, res) => {
  const type = req.body?.type;
  if (type === "capture" || type === "collect") return runPm(["collect"], res);
  if (type === "sync")    return runPm(["sync"],    res);
  if (type === "restart") return runPm(["service", "restart"], res);
  res.json({ ok: true, queued: false, local: true });
});

app.listen(PORT, () => {
  console.info(`[receiver] local dev on http://localhost:${PORT}`);
  console.info(`[receiver] ingestUrl: http://localhost:${PORT}/api/v1/ingest`);
});
