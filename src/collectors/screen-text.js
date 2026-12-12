import { createHash } from "node:crypto";
import { readActiveWindow } from "./active-window.js";
import { getScreenTextSource } from "../screen-text/index.js";

// Captures the visible text of the foreground window via the OS Accessibility API
// (see src/screen-text/) — the text counterpart of the screenshot collector. It
// reads only what is rendered on screen and exposed to assistive tech, never an
// app's private store, so it keeps the project's "OS-surfaced data only" boundary.
//
// Gated to `screenText.apps` (same idea as focusCapture) so it only grabs text
// from messaging apps, not everything the child reads. Self-throttled to
// `screenText.minSeconds`, and deduped against the last capture so an unchanged
// window doesn't emit the same text every cycle.
export const screenTextCollector = {
  name: "screen-text",

  async collect({ repo, config, log = console }) {
    const cfg = config.screenText ?? {};
    if (cfg.enabled === false) return;

    const source = getScreenTextSource(config);
    if (!source) return; // unsupported platform / source: off

    // Throttle.
    const minMs = (cfg.minSeconds ?? 60) * 1000;
    const last = repo.getState("last_screen_text_at");
    if (last && Date.now() - new Date(last).getTime() < minMs) return;

    try {
      // Cheap gate first: only read the (expensive) accessibility tree when a
      // configured app is in front. Match app name OR window title.
      const win = await readActiveWindow({ log });
      if (!win) return;
      const apps = cfg.apps ?? [];
      const hay = `${win.owner?.name ?? ""} ${win.title ?? ""}`.toLowerCase();
      if (apps.length && !apps.some((a) => hay.includes(String(a).toLowerCase()))) return;

      const res = await source.read({ config, log });
      // Mark the attempt either way so a blocked/timed-out read doesn't retry
      // on every 30s collect tick.
      repo.setState("last_screen_text_at", new Date().toISOString());
      if (!res) return; // could not read (no Accessibility permission / timeout)

      let text = (res.text ?? "").trim();
      if (!text) return;
      const maxChars = cfg.maxChars ?? 8000;
      if (text.length > maxChars) text = text.slice(0, maxChars);

      // Skip if identical to the previous capture.
      const hash = createHash("sha256").update(text).digest("hex");
      if (repo.getState("last_screen_text_hash") === hash) return;
      repo.setState("last_screen_text_hash", hash);

      repo.addEvent("screen_text", {
        app: res.app || win.owner?.name || "unknown",
        title: win.title ?? "",
        text,
        chars: text.length,
        partial: !!res.partial,
      });
      log.info(`[collect:screen-text] ${res.app || win.owner?.name || "?"} — ${text.length} chars`);
    } catch (err) {
      log.error(`[collect:screen-text] ${err.message}`);
    }
  },
};
