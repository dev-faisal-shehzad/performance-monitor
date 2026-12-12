// Run the receiver locally (same Express app Vercel serves), for testing before
// deploy. Reads a local .env if present. On Vercel this file is unused.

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
createApp().listen(PORT, () => {
  console.info(`[receiver] local dev on http://localhost:${PORT}`);
  console.info(`[receiver] ingestUrl: http://localhost:${PORT}/api/v1/ingest`);
});
