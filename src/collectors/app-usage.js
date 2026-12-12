import { readActiveWindow } from "./active-window.js";
import { maybeFocusCapture } from "./screenshot.js";

// Samples the foreground app/window and records one `app_usage` event. Also
// triggers a focus screenshot when the active window is a configured app
// (reuses the window already read here — no extra probe).
// Uses documented OS APIs via active-win; does NOT read any app's storage.
// (macOS needs Screen Recording permission for titles; Linux needs X11.)
export const appUsageCollector = {
  name: "app-usage",

  async collect({ repo, config, log = console }) {
    try {
      const win = await readActiveWindow({ log });
      if (!win) return; // locked screen / nothing focused

      repo.addEvent("app_usage", {
        app: win.owner?.name ?? "unknown",
        title: win.title ?? "",
        bundleId: win.owner?.bundleId ?? null,
        pid: win.owner?.processId ?? null,
        platform: win.platform,
      });

      await maybeFocusCapture({ repo, config, log, win });
    } catch (err) {
      log.error(`[collect:app-usage] ${err.message}`);
    }
  },
};
