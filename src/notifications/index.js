import { join } from "node:path";
import { macosNotificationSource } from "./macos.js";
import { windowsNotificationSource } from "./windows.js";
import { fileNotificationSource } from "./file.js";

// Picks the notification source per config/platform. Each source has
// `async read(repo, log) -> { items, cursorKey, cursor } | null` (null = could
// not read). Each manages its own cursor so only new notifications are emitted.
export function getNotificationSource(config) {
  const mode = config.notifications?.source ?? "auto";
  if (mode === "off") return null;

  const filePath = config.notifications?.file || join(config.projectRoot, "data", "notifications.json");

  if (mode === "file") return fileNotificationSource(filePath);
  if (mode === "macos") return macosNotificationSource;
  if (mode === "windows") return windowsNotificationSource;

  if (process.platform === "darwin") return macosNotificationSource;
  if (process.platform === "win32") return windowsNotificationSource;
  return fileNotificationSource(filePath);
}
