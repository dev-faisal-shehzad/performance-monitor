#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { Repository } from "./repository.js";
import { SyncClient } from "./sync.js";
import { Scheduler } from "./scheduler.js";
import { runAllCollectors } from "./collectors/index.js";
import { checkPermissions, grantHelp } from "./permissions.js";
import { loadLocalIntervals } from "./commands.js";

// Fetch remote config from server on first boot if no local overrides are stored.
async function fetchRemoteConfigOnce({ repo, config }) {
  const hasLocal = ["collectSeconds", "syncSeconds", "commandsSeconds"].some(
    (k) => repo.getState(`remote_cfg_${k}`)
  );
  if (hasLocal) return; // already have local overrides
  const { ingestUrl, enrollmentToken } = config.server;
  if (!ingestUrl) return;
  try {
    const url = ingestUrl.replace(/\/ingest$/, "/agent-config");
    const res = await fetch(url, { headers: { authorization: `Bearer ${enrollmentToken}` } });
    if (!res.ok) return;
    const { intervals } = await res.json();
    if (!intervals) return;
    for (const [k, v] of Object.entries(intervals)) {
      const num = parseFloat(v);
      if (!isNaN(num) && num > 0) repo.setState(`remote_cfg_${k}`, String(num));
    }
    console.info("[agent] remote config loaded from server");
  } catch { /* non-fatal */ }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const config = loadConfig();
  const db = openDb(config.dbPath);
  const repo = new Repository(db);
  const sync = new SyncClient(repo, config);

  // One-shot modes, handy for cron/launchd and for testing.
  if (args.has("--grant")) {
    await grantHelp({});
    db.close();
    return;
  }
  if (args.has("--check-perms")) {
    const results = await checkPermissions({ repo });
    for (const r of results) console.info(`  ${r.status.toUpperCase().padEnd(7)} ${r.label} — ${r.detail}`);
    db.close();
    return;
  }
  if (args.has("--collect-now")) {
    await runAllCollectors(repo, config);
    console.info(`[collect] done — ${repo.countUnsynced()} unsynced events buffered`);
    db.close();
    return;
  }
  if (args.has("--sync-now")) {
    await sync.syncOnce();
    db.close();
    return;
  }

  // Default: long-running foreground agent. Check permissions once at startup so
  // a missing grant shows up loudly (and on the dashboard) instead of silently.
  await checkPermissions({ repo });

  // On first boot (no local interval overrides), fetch remote config from server.
  await fetchRemoteConfigOnce({ repo, config });

  const scheduler = new Scheduler(repo, sync, config);
  scheduler.start();

  const shutdown = () => {
    console.info("[agent] shutting down");
    scheduler.stop();
    db.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
