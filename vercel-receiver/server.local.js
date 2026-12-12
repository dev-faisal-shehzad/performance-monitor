// Run the receiver locally (same Express app Vercel serves), for testing before
// deploy. Reads a local .env if present. On Vercel this file is unused.

// Use local SQLite instead of Supabase when running via pm run server
process.env.PM_LOCAL_MODE = "1";

// Node 20 lacks native WebSocket; set the global before Supabase is imported.
import { WebSocket } from "ws";
if (!globalThis.WebSocket) globalThis.WebSocket = WebSocket;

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

// Extra local-only endpoint: trigger a manual sync of the agent
app.post("/api/local/sync", (_req, res) => {
  import("node:child_process").then(({ execFile }) => {
    const pmBin = process.env.PM_BIN || "pm";
    execFile(pmBin, ["sync"], { timeout: 60000 }, (err, stdout, stderr) => {
      if (err) return res.status(500).json({ ok: false, error: err.message, stderr });
      res.json({ ok: true, output: stdout || "Sync triggered." });
    });
  });
});

app.listen(PORT, () => {
  console.info(`[receiver] local dev on http://localhost:${PORT}`);
  console.info(`[receiver] ingestUrl: http://localhost:${PORT}/api/v1/ingest`);
});
