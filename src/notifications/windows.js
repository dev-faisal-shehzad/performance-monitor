import Database from "better-sqlite3";
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// %LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db
const DB = process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, "Microsoft", "Windows", "Notifications", "wpndatabase.db")
  : null;
const WIN_EPOCH_MS = 11644473600000; // ms between 1601-01-01 and 1970-01-01
const CURSOR = "notif_cursor_windows";

const decode = (s) =>
  String(s).replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'");

// Toast payloads are XML; the <text> elements hold the title + body lines.
function parseToast(payload) {
  const texts = [...String(payload).matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)]
    .map((m) => decode(m[1]).trim())
    .filter(Boolean);
  return { title: texts[0] || "", subtitle: "", body: texts.slice(1).join(" ") };
}

// Reads the Windows Action Center database. ArrivalTime is a 64-bit FILETIME,
// so integers are read as BigInt to avoid precision loss. Not yet live-verified.
export const windowsNotificationSource = {
  async read(repo, log = console) {
    if (!DB || !existsSync(DB)) return null;
    const tmp = join(tmpdir(), `guardian-wnotif-${process.pid}.db`);
    try {
      copyFileSync(DB, tmp);
      for (const s of ["-wal", "-shm"]) if (existsSync(DB + s)) copyFileSync(DB + s, tmp + s);
    } catch (err) {
      log?.error?.(`[notifications:windows] cannot read DB: ${err.message}`);
      return null;
    }
    try {
      const db = new Database(tmp, { readonly: true });
      const cursorStr = repo.getState(CURSOR);

      if (cursorStr == null) {
        const m = db.prepare("SELECT MAX(ArrivalTime) m FROM Notification").safeIntegers(true).get()?.m;
        db.close();
        return { items: [], cursorKey: CURSOR, cursor: (m ?? 0n).toString() };
      }

      const rows = db.prepare(
        `SELECT n.ArrivalTime at, n.Payload payload, h.PrimaryId app
         FROM Notification n LEFT JOIN NotificationHandler h ON h.RecordId = n.HandlerId
         WHERE n.ArrivalTime > ? ORDER BY n.ArrivalTime ASC LIMIT 500`
      ).safeIntegers(true).all(BigInt(cursorStr));
      db.close();

      let maxAt = BigInt(cursorStr);
      const items = rows.map((r) => {
        if (r.at > maxAt) maxAt = r.at;
        return {
          app: r.app || "",
          ...parseToast(r.payload),
          at: new Date(Number(r.at / 10000n) - WIN_EPOCH_MS).toISOString(),
        };
      });
      return { items, cursorKey: CURSOR, cursor: maxAt.toString() };
    } catch (err) {
      log?.error?.(`[notifications:windows] ${err.message}`);
      return null;
    } finally {
      for (const s of ["", "-wal", "-shm"]) try { rmSync(tmp + s); } catch {}
    }
  },
};
