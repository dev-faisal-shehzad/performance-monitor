import Database from "better-sqlite3";
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseBuffer } from "bplist-parser";

const DB = join(homedir(), "Library/Group Containers/group.com.apple.usernoted/db2/db");
const MAC_EPOCH = 978307200; // seconds between 1970-01-01 and 2001-01-01
const CURSOR = "notif_cursor_macos";

// The `data` column is a binary plist; the notification text lives under `req`.
function textFrom(buf) {
  try {
    const [obj] = parseBuffer(buf);
    const req = obj?.req ?? obj ?? {};
    return { title: req.titl ?? "", subtitle: req.subt ?? "", body: req.body ?? "" };
  } catch {
    return { title: "", subtitle: "", body: "" };
  }
}

// Reads the macOS Notification Center database (the delivered banners). Needs
// Full Disk Access granted to the agent's node binary. Copies the DB to temp so
// the live file is never locked; returns null if it cannot read (e.g. no FDA).
export const macosNotificationSource = {
  async read(repo, log = console) {
    if (!existsSync(DB)) return null;
    const tmp = join(tmpdir(), `guardian-notif-${process.pid}.db`);
    try {
      copyFileSync(DB, tmp);
      for (const s of ["-wal", "-shm"]) if (existsSync(DB + s)) copyFileSync(DB + s, tmp + s);
    } catch (err) {
      log?.error?.(`[notifications:macos] cannot read DB (Full Disk Access?): ${err.message}`);
      return null;
    }
    try {
      const db = new Database(tmp, { readonly: true });
      const cursorStr = repo.getState(CURSOR);

      // First run: baseline to the newest delivered notification, emit nothing.
      if (cursorStr == null) {
        const m = db.prepare("SELECT MAX(delivered_date) m FROM record").get()?.m;
        db.close();
        return { items: [], cursorKey: CURSOR, cursor: m ?? Date.now() / 1000 };
      }

      const rows = db.prepare(
        `SELECT r.delivered_date dd, a.identifier app, r.data data
         FROM record r LEFT JOIN app a ON a.app_id = r.app_id
         WHERE r.data IS NOT NULL AND r.delivered_date > ?
         ORDER BY r.delivered_date ASC LIMIT 500`
      ).all(Number(cursorStr));
      db.close();

      let maxDd = Number(cursorStr);
      const items = rows.map((r) => {
        if (r.dd > maxDd) maxDd = r.dd;
        return {
          app: r.app || "",
          ...textFrom(r.data),
          at: new Date((r.dd + MAC_EPOCH) * 1000).toISOString(),
        };
      });
      return { items, cursorKey: CURSOR, cursor: maxDd };
    } catch (err) {
      log?.error?.(`[notifications:macos] ${err.message}`);
      return null;
    } finally {
      for (const s of ["", "-wal", "-shm"]) try { rmSync(tmp + s); } catch {}
    }
  },
};
