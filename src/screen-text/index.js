import { macosScreenTextSource } from "./macos.js";
import { windowsScreenTextSource } from "./windows.js";

// Picks the on-screen-text source per config/platform. A source has
// `async read({ config, log }) -> { app, text } | null` (null = could not read).
// Linux has no portable accessibility-text path here, so it returns no source.
export function getScreenTextSource(config) {
  const mode = config.screenText?.source ?? "auto";
  if (mode === "off") return null;

  if (mode === "macos") return macosScreenTextSource;
  if (mode === "windows") return windowsScreenTextSource;

  if (process.platform === "darwin") return macosScreenTextSource;
  if (process.platform === "win32") return windowsScreenTextSource;
  return null;
}
