import { readFileSync, existsSync, unlinkSync } from "node:fs";
import { getRemoteFlag } from "./commands.js";

// Pushes buffered events to the server in idempotent batches, then uploads
// any pending asset files (screenshots) separately — files never go inside the
// JSON batch. The server upserts by uuid, so retried batches/uploads are no-ops.
export class SyncClient {
  constructor(repo, config, log = console) {
    this.repo = repo;
    this.config = config;
    this.log = log;
  }

  async syncOnce() {
    const { ingestUrl } = this.config.server;
    if (!ingestUrl) {
      this.log.warn("[sync] no server.ingestUrl configured — skipping");
      return { skipped: true };
    }

    try {
      const storeEvents = getRemoteFlag(this.repo, "storeEvents");
      const storeScreenshots = getRemoteFlag(this.repo, "storeScreenshots");

      // Always register the device (heartbeat) and send screenshot events even when storeEvents=false.
      const sent = await this._pushEvents({ screenshotOnly: !storeEvents });
      const uploaded = storeScreenshots ? await this._uploadAssets() : 0;

      if (!storeEvents) this.log.info("[sync] event storage disabled — sending screenshots + heartbeat only");
      if (!storeScreenshots) this.log.info("[sync] screenshot storage disabled by server config — skipping");

      this.repo.setState("last_sync_at", new Date().toISOString());
      this.repo.setState("last_error", "");
      const prunedEvents = this.repo.pruneSynced(this.config.retention.keepSyncedDays);
      // When storeEvents is off, activity/system events will never be synced —
      // purge them so they don't pile up indefinitely in the local DB.
      if (!storeEvents) this.repo.pruneNeverSync();
      const prunedAssets = this._pruneAssetFiles();

      this.log.info(
        `[sync] ok — events ${sent}, files ${uploaded}, pruned ${prunedEvents}+${prunedAssets}, remaining ${this.repo.countUnsynced()}`
      );
      return { sent, uploaded, prunedEvents, prunedAssets };
    } catch (err) {
      // Leave everything unsynced; the next cycle retries it.
      this.repo.setState("last_error", err.message);
      this.repo.setState("last_error_at", new Date().toISOString());
      this.log.error(`[sync] failed, will retry next cycle: ${err.message}`);
      return { failed: true, error: err.message };
    }
  }

  async _pushEvents({ screenshotOnly = false } = {}) {
    const { ingestUrl, enrollmentToken } = this.config.server;
    let total = 0;

    // Always send at least one request so the server registers this device.
    let firstBatch = true;
    for (;;) {
      let batch = this.repo.getUnsynced(this.config.batchSize);
      if (screenshotOnly) batch = batch.filter((e) => e.type === "screenshot" || e.type === "typed_message");
      if (batch.length === 0) {
        // Send empty heartbeat on first iteration so device is registered.
        if (!firstBatch) break;
        firstBatch = false;
        const res = await fetch(ingestUrl, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${enrollmentToken}` },
          body: JSON.stringify({ deviceId: this.config.deviceId, deviceLabel: this.config.deviceLabel, sentAt: new Date().toISOString(), events: [] }),
        });
        if (!res.ok) { const b = await res.text().catch(() => ""); throw new Error(`ingest ${res.status} ${b.slice(0, 160)}`); }
        break;
      }
      firstBatch = false;

      const res = await fetch(ingestUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${enrollmentToken}`,
        },
        body: JSON.stringify({
          deviceId: this.config.deviceId,
          deviceLabel: this.config.deviceLabel,
          sentAt: new Date().toISOString(),
          events: batch,
        }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`ingest ${res.status} ${body.slice(0, 160)}`);
      }
      this.repo.markSynced(batch.map((e) => e.uuid));
      total += batch.length;
    }
    return total;
  }

  async _uploadAssets() {
    const { assetUploadUrl, enrollmentToken } = this.config.server;
    if (!assetUploadUrl) return 0;

    let uploaded = 0;
    for (;;) {
      const assets = this.repo.getPendingAssets(50);
      if (assets.length === 0) break;

      for (const a of assets) {
        if (!existsSync(a.path)) {
          // File vanished (manually deleted?) — stop it from blocking the queue.
          this.repo.markAssetUploaded(a.uuid);
          continue;
        }
        const res = await fetch(`${assetUploadUrl.replace(/\/$/, "")}/${a.uuid}`, {
          method: "PUT",
          headers: {
            "content-type": a.kind === "screenshot" ? "image/jpeg" : "application/octet-stream",
            authorization: `Bearer ${enrollmentToken}`,
            "x-device-id": this.config.deviceId,
            "x-sha256": a.sha256,
            "x-captured-at": a.captured_at,
          },
          body: readFileSync(a.path),
        });
        if (!res.ok) {
          const body = await res.text().catch(() => "");
          throw new Error(`asset upload ${res.status} ${body.slice(0, 160)}`);
        }
        this.repo.markAssetUploaded(a.uuid);
        uploaded += 1;
      }
    }
    return uploaded;
  }

  // Delete local screenshot files once uploaded and older than retention.
  _pruneAssetFiles() {
    const prunable = this.repo.getPrunableAssets(this.config.retention.keepSyncedDays);
    let removed = 0;
    for (const a of prunable) {
      try {
        if (existsSync(a.path)) unlinkSync(a.path);
      } catch {
        /* best effort */
      }
      this.repo.deleteAsset(a.uuid);
      removed += 1;
    }
    return removed;
  }
}
