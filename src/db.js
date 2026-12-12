import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS events (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     uuid        TEXT NOT NULL UNIQUE,
     type        TEXT NOT NULL,
     captured_at TEXT NOT NULL,
     payload     TEXT NOT NULL,
     synced_at   TEXT
   );`,
  `CREATE INDEX IF NOT EXISTS idx_events_unsynced
     ON events(id) WHERE synced_at IS NULL;`,
  `CREATE TABLE IF NOT EXISTS sync_state (
     key   TEXT PRIMARY KEY,
     value TEXT
   );`,
  // Binary captures (screenshots) live on disk; this row tracks the file and
  // whether its bytes have been uploaded. The matching `screenshot` event in
  // the events table carries the metadata and links back via assetUuid.
  `CREATE TABLE IF NOT EXISTS assets (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     uuid        TEXT NOT NULL UNIQUE,
     event_uuid  TEXT,
     kind        TEXT NOT NULL,
     path        TEXT NOT NULL,
     sha256      TEXT NOT NULL,
     bytes       INTEGER NOT NULL,
     captured_at TEXT NOT NULL,
     uploaded_at TEXT
   );`,
  `CREATE INDEX IF NOT EXISTS idx_assets_pending
     ON assets(id) WHERE uploaded_at IS NULL;`,
  // Persisted set of contacts already observed, so "new contact" detection
  // survives restarts and only fires for genuinely new entries.
  `CREATE TABLE IF NOT EXISTS contacts_seen (
     key           TEXT PRIMARY KEY,
     name          TEXT,
     handle        TEXT,
     first_seen_at TEXT NOT NULL
   );`,
];

export function openDb(dbPath) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL"); // survives crashes, allows read while writing
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  for (const stmt of MIGRATIONS) db.exec(stmt);
  return db;
}
