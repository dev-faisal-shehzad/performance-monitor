import { createClient } from "@supabase/supabase-js";
import { WebSocket } from "ws";

// Supabase JS v2 checks for a global WebSocket on Node < 22.
if (!globalThis.WebSocket) globalThis.WebSocket = WebSocket;

// One service-role client, created lazily so importing the app without env set
// (e.g. to serve static files locally) doesn't throw. The service role key
// bypasses RLS and must never leave the server.
let _client;

export function supabase() {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set");
  }
  _client = createClient(url, key, { auth: { persistSession: false }, global: { fetch: fetch.bind(globalThis) }, realtime: { webSocketClass: WebSocket } });
  return _client;
}

export const BUCKET = process.env.SUPABASE_BUCKET || "screenshots";
