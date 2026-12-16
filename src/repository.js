import { randomUUID } from "node:crypto";

// Thin data layer over the SQLite buffer. Collectors write here; the sync
// client reads unsynced rows / pending assets and marks them once the server acks.
export class Repository {
  constructor(db) {
    this.db = db;
    this._insert = db.prepare(
      `INSERT OR IGNORE INTO events (uuid, type, captured_at, payload)
       VALUES (@uuid, @type, @captured_at, @payload)`
    );
    this._getUnsynced = db.prepare(
      `SELECT uuid, type, captured_at, payload
       FROM events WHERE synced_at IS NULL ORDER BY id LIMIT ?`
    );
    this._countUnsynced = db.prepare(
      `SELECT COUNT(*) AS n FROM events WHERE synced_at IS NULL`
    );
    this._insertAsset = db.prepare(
      `INSERT OR IGNORE INTO assets (uuid, event_uuid, kind, path, sha256, bytes, captured_at)
       VALUES (@uuid, @event_uuid, @kind, @path, @sha256, @bytes, @captured_at)`
    );
    this._getPendingAssets = db.prepare(
      `SELECT uuid, kind, path, sha256, bytes, captured_at
       FROM assets WHERE uploaded_at IS NULL ORDER BY id LIMIT ?`
    );
    this._markAssetUploaded = db.prepare(`UPDATE assets SET uploaded_at = ? WHERE uuid = ?`);
    this._getPrunableAssets = db.prepare(
      `SELECT uuid, path FROM assets WHERE uploaded_at IS NOT NULL AND captured_at < ?`
    );
    this._deleteAsset = db.prepare(`DELETE FROM assets WHERE uuid = ?`);
    this._getAsset = db.prepare(`SELECT uuid, path, uploaded_at FROM assets WHERE uuid = ?`);
    this._getSeenContactKeys = db.prepare(`SELECT key FROM contacts_seen`);
    this._markContactSeen = db.prepare(
      `INSERT OR IGNORE INTO contacts_seen (key, name, handle, first_seen_at)
       VALUES (@key, @name, @handle, @first_seen_at)`
    );
    this._getState = db.prepare(`SELECT value FROM sync_state WHERE key = ?`);
    this._setState = db.prepare(
      `INSERT INTO sync_state (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    );
  }

  // --- events ---

  addEvent(type, payload, capturedAt = new Date()) {
    this._insert.run({
      uuid: randomUUID(),
      type,
      captured_at: capturedAt.toISOString(),
      payload: JSON.stringify(payload ?? {}),
    });
  }

  getUnsynced(limit) {
    return this._getUnsynced.all(limit).map((r) => ({
      uuid: r.uuid,
      type: r.type,
      capturedAt: r.captured_at,
      payload: JSON.parse(r.payload),
    }));
  }

  countUnsynced() {
    return this._countUnsynced.get().n;
  }

  markSynced(uuids) {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`UPDATE events SET synced_at = ? WHERE uuid = ?`);
    const tx = this.db.transaction((rows) => {
      for (const uuid of rows) stmt.run(now, uuid);
    });
    tx(uuids);
  }

  pruneSynced(keepDays) {
    const cutoff = new Date(Date.now() - keepDays * 86_400_000).toISOString();
    return this.db
      .prepare(`DELETE FROM events WHERE synced_at IS NOT NULL AND captured_at < ?`)
      .run(cutoff).changes;
  }

  // Remove activity/system events that will never be synced (storeEvents=false).
  // Keeps screenshot and typed_message events (they do get synced).
  pruneNeverSync() {
    return this.db
      .prepare(`DELETE FROM events WHERE type NOT IN ('screenshot','typed_message') AND synced_at IS NULL`)
      .run().changes;
  }

  // --- assets (files captured to disk, e.g. screenshots) ---

  // Records the on-disk file as an asset AND a matching `screenshot` event,
  // in one transaction so a timeline row never exists without its file row.
  addScreenshot({ uuid, path, sha256, bytes, display = null, reason = "interval", capturedAt = new Date() }) {
    const assetUuid = uuid ?? randomUUID();
    const eventUuid = randomUUID();
    const at = capturedAt.toISOString();
    const tx = this.db.transaction(() => {
      this._insert.run({
        uuid: eventUuid,
        type: "screenshot",
        captured_at: at,
        payload: JSON.stringify({ assetUuid, sha256, bytes, display, reason }),
      });
      this._insertAsset.run({
        uuid: assetUuid,
        event_uuid: eventUuid,
        kind: "screenshot",
        path,
        sha256,
        bytes,
        captured_at: at,
      });
    });
    tx();
    return assetUuid;
  }

  getPendingAssets(limit) {
    return this._getPendingAssets.all(limit);
  }

  markAssetUploaded(uuid) {
    this._markAssetUploaded.run(new Date().toISOString(), uuid);
  }

  // Assets whose bytes are uploaded and older than keepDays — safe to delete on disk.
  getPrunableAssets(keepDays) {
    const cutoff = new Date(Date.now() - keepDays * 86_400_000).toISOString();
    return this._getPrunableAssets.all(cutoff);
  }

  deleteAsset(uuid) {
    this._deleteAsset.run(uuid);
  }

  getAsset(uuid) {
    return this._getAsset.get(uuid) ?? null;
  }

  // --- contacts (new-contact detection) ---

  getSeenContactKeys() {
    return new Set(this._getSeenContactKeys.all().map((r) => r.key));
  }

  markContactSeen({ key, name = "", handle = "" }) {
    this._markContactSeen.run({ key, name, handle, first_seen_at: new Date().toISOString() });
  }

  // --- key/value state ---

  getState(key) {
    return this._getState.get(key)?.value ?? null;
  }

  setState(key, value) {
    this._setState.run(key, String(value));
  }
}
