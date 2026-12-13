import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, "..");

const DEFAULTS = {
  deviceId: "unknown-device",
  deviceLabel: "",
  server: { ingestUrl: "", assetUploadUrl: "", commandsUrl: "", enrollmentToken: "" },
  intervals: { collectSeconds: 2, syncSeconds: 1800, screenshotSeconds: 300, contactsSeconds: 3600, notificationsSeconds: 60, systemSeconds: 60, commandsSeconds: 10, typedMessageSeconds: 0.3 },
  retention: { keepSyncedDays: 7 },
  batchSize: 2000,
  dbPath: join(projectRoot, "data", "guardian.db"),
  screenshotsDir: join(projectRoot, "data", "screenshots"),
  screenshot: { maxWidth: 1280, quality: 60 },
  system: { topProcesses: 5 },
  contacts: { source: "auto", file: join(projectRoot, "data", "contacts.json") },
  notifications: { source: "auto", file: join(projectRoot, "data", "notifications.json") },
  focusCapture: {
    enabled: true,
    minSeconds: 20,
    // Per-app override of minSeconds: a snapshot every N seconds while that app
    // is in front (matched case-insensitively against the app name or window
    // title). Anything not listed falls back to minSeconds.
    appSeconds: { WhatsApp: 2, Messenger: 2, Telegram: 2, Signal: 2, Messages: 2, Discord: 2, Instagram: 2, Snapchat: 2 },
    apps: ["WhatsApp", "Messenger", "Telegram", "Signal", "Messages", "Discord", "Instagram", "Snapchat"],
  },
  // Takes a snapshot on each mouse click while a monitored app is in front — the
  // click counterpart of focusCapture. macOS + Windows (driven by a small OS
  // helper: osascript on macOS, PowerShell on Windows); throttled to minSeconds
  // so rapid clicking doesn't spam screenshots.
  clickCapture: {
    enabled: true,
    minSeconds: 1,
    apps: ["WhatsApp", "Messenger", "Telegram", "Signal", "Messages", "Discord", "Instagram", "Snapchat"],
  },
  // On-screen text capture via the OS accessibility layer (text equivalent of a
  // screenshot): macOS Accessibility API, Windows UI Automation. Gated to the
  // same messaging apps. macOS needs the Accessibility permission; Windows needs
  // none. source: auto | macos | windows | off.
  screenText: {
    enabled: true,
    source: "auto",
    minSeconds: 60,
    maxChars: 8000,
    timeoutMs: 10000,
    maxElements: 8000,
    apps: ["WhatsApp", "Messenger", "Telegram", "Signal", "Messages", "Discord", "Instagram", "Snapchat"],
  },
  // Captures the message being composed in a monitored messaging app (the
  // focused field's text). The draft is kept while typing; when the compose box
  // clears (Enter/Send) the text is recorded. Uses the same accessibility source
  // as screenText (macOS Accessibility permission; Windows none). source: auto |
  // macos | windows | off (shared with screenText).
  typedMessage: {
    enabled: true,
    minSeconds: 5,
    maxChars: 4000,
    timeoutMs: 5000,
    apps: ["WhatsApp", "Messenger", "Telegram", "Signal", "Messages", "Discord", "Instagram", "Snapchat"],
  },
};

function deepMerge(base, override) {
  const out = { ...base };
  for (const [k, v] of Object.entries(override ?? {})) {
    out[k] = v && typeof v === "object" && !Array.isArray(v) ? deepMerge(base[k] ?? {}, v) : v;
  }
  return out;
}

// config.json (local, git-ignored) overrides defaults; a few env vars override that.
export function loadConfig() {
  const configPath = process.env.PM_CONFIG || join(projectRoot, "config.json");
  let fileConfig = {};
  if (existsSync(configPath)) {
    fileConfig = JSON.parse(readFileSync(configPath, "utf8").replace(/^﻿/, ""));
  }
  const merged = deepMerge(DEFAULTS, fileConfig);

  if (process.env.PM_INGEST_URL) merged.server.ingestUrl = process.env.PM_INGEST_URL;
  if (process.env.PM_ASSET_URL) merged.server.assetUploadUrl = process.env.PM_ASSET_URL;
  if (process.env.PM_TOKEN) merged.server.enrollmentToken = process.env.PM_TOKEN;
  if (process.env.PM_DB_PATH) merged.dbPath = process.env.PM_DB_PATH;

  // If only the ingest URL is set, derive the asset + commands endpoints next to it.
  if (!merged.server.assetUploadUrl && merged.server.ingestUrl) {
    merged.server.assetUploadUrl = merged.server.ingestUrl.replace(/\/ingest\/?$/, "/assets");
  }
  if (!merged.server.commandsUrl && merged.server.ingestUrl) {
    merged.server.commandsUrl = merged.server.ingestUrl.replace(/\/ingest\/?$/, "/commands");
  }

  merged.projectRoot = projectRoot;
  return merged;
}
