import { readFileSync, existsSync } from "node:fs";

const CURSOR = "notif_cursor_file";

// Reads notifications from a JSON file — the testing hook and a manual source.
// Each item: { app, title, subtitle, body, at } where `at` is an ISO timestamp.
export function fileNotificationSource(path) {
  return {
    async read(repo, log = console) {
      if (!existsSync(path)) return null;
      let data;
      try {
        data = JSON.parse(readFileSync(path, "utf8"));
      } catch (err) {
        log?.error?.(`[notifications:file] ${err.message}`);
        return null;
      }
      if (!Array.isArray(data)) return null;

      const sorted = data.filter((d) => d && d.at).sort((a, b) => new Date(a.at) - new Date(b.at));
      const cursorStr = repo.getState(CURSOR);

      if (cursorStr == null) {
        const max = sorted.length ? sorted.at(-1).at : new Date().toISOString();
        return { items: [], cursorKey: CURSOR, cursor: max };
      }

      const items = sorted
        .filter((d) => new Date(d.at) > new Date(cursorStr))
        .map((d) => ({
          app: d.app || "",
          title: d.title || "",
          subtitle: d.subtitle || "",
          body: d.body || "",
          at: d.at,
        }));
      const cursor = items.length ? items.at(-1).at : cursorStr;
      return { items, cursorKey: CURSOR, cursor };
    },
  };
}
