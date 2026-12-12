import screenshot from "screenshot-desktop";
import { createHash, randomUUID } from "node:crypto";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { compressScreenshot } from "../image.js";

// Core capture: grab the screen, compress, write to disk, record asset + event.
// `reason` is stored on the event ("interval", "focus", "click" or "manual") so
// you can tell a routine snapshot from one taken when a messaging app came to
// the front or the user clicked in it.
export async function captureAndStore({ repo, config, log = console, reason = "interval" }) {
  const raw = await screenshot({ format: "jpg" }); // default display, JPG buffer
  const { buffer: buf } = await compressScreenshot(raw, config.screenshot, log);
  const sha256 = createHash("sha256").update(buf).digest("hex");
  const capturedAt = new Date();
  const assetUuid = randomUUID();

  mkdirSync(config.screenshotsDir, { recursive: true });
  const stamp = capturedAt.toISOString().replace(/[:.]/g, "-");
  const file = join(config.screenshotsDir, `${stamp}-${assetUuid.slice(0, 8)}.jpg`);
  writeFileSync(file, buf);

  repo.addScreenshot({ uuid: assetUuid, path: file, sha256, bytes: buf.length, reason, capturedAt });
  repo.setState("last_screenshot_at", capturedAt.toISOString());
  log.info(
    `[screenshot:${reason}] ${(raw.length / 1024).toFixed(0)} KB -> ${(buf.length / 1024).toFixed(0)} KB`
  );
  return buf.length;
}

// Routine snapshot every intervals.screenshotSeconds (self-throttled).
export const screenshotCollector = {
  name: "screenshot",

  async collect({ repo, config, log = console }) {
    const everyMs = (config.intervals.screenshotSeconds ?? 300) * 1000;
    const last = repo.getState("last_screenshot_at");
    if (last && Date.now() - new Date(last).getTime() < everyMs) return;
    try {
      await captureAndStore({ repo, config, log, reason: "interval" });
    } catch (err) {
      log.error(`[collect:screenshot] ${err.message}`);
    }
  },
};

// Takes a snapshot when a configured app is the foreground window, throttled
// per app so rapid window switches don't spam. The interval is
// focusCapture.minSeconds by default, but focusCapture.appSeconds can override it
// for a specific app (e.g. WhatsApp every 5s). Driven by the active window the
// app-usage collector already read — no extra probe. Matches on app name OR
// window title, so a browser tab counts too.
export async function maybeFocusCapture({ repo, config, log = console, win }) {
  const cfg = config.focusCapture ?? {};
  if (cfg.enabled === false || !win) return;

  const apps = cfg.apps ?? [];
  const hay = `${win.owner?.name ?? ""} ${win.title ?? ""}`.toLowerCase();
  const app = apps.find((a) => hay.includes(String(a).toLowerCase()));
  if (!app) return;

  // Per-app interval override, matched case-insensitively; else minSeconds.
  const appSeconds = cfg.appSeconds ?? {};
  const overrideKey = Object.keys(appSeconds).find((k) => k.toLowerCase() === app.toLowerCase());
  const minMs = (overrideKey ? appSeconds[overrideKey] : cfg.minSeconds ?? 20) * 1000;

  // Throttle per app so a fast cadence (WhatsApp) doesn't hold back the others.
  const stateKey = `last_focus_shot_at:${app.toLowerCase()}`;
  const last = repo.getState(stateKey);
  if (last && Date.now() - new Date(last).getTime() < minMs) return;

  try {
    await captureAndStore({ repo, config, log, reason: "focus" });
    repo.setState(stateKey, new Date().toISOString());
  } catch (err) {
    log.error(`[focus-capture] ${err.message}`);
  }
}

// Takes a snapshot on each mouse click while a configured app is in front — the
// click counterpart of maybeFocusCapture. Throttled to clickCapture.minSeconds
// so a burst of clicks doesn't spam screenshots. The throttle is claimed before
// the capture so overlapping clicks can't both slip through.
export async function maybeClickCapture({ repo, config, log = console, win }) {
  const cfg = config.clickCapture ?? {};
  if (cfg.enabled === false || !win) return;

  const apps = cfg.apps ?? [];
  const hay = `${win.owner?.name ?? ""} ${win.title ?? ""}`.toLowerCase();
  if (apps.length && !apps.some((a) => hay.includes(String(a).toLowerCase()))) return;

  const minMs = (cfg.minSeconds ?? 1) * 1000;
  const last = repo.getState("last_click_shot_at");
  if (last && Date.now() - new Date(last).getTime() < minMs) return;

  repo.setState("last_click_shot_at", new Date().toISOString());
  try {
    await captureAndStore({ repo, config, log, reason: "click" });
  } catch (err) {
    log.error(`[click-capture] ${err.message}`);
  }
}
