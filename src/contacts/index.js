import { join } from "node:path";
import { macosContactSource } from "./macos.js";
import { fileContactSource } from "./file.js";

// Picks the contact source per config/platform. Each source has
// `async read(log) -> Array | null` (null = could not read; never diffed).
export function getContactSource(config) {
  const mode = config.contacts?.source ?? "auto";
  if (mode === "off") return null;

  const filePath = config.contacts?.file || join(config.projectRoot, "data", "contacts.json");

  if (mode === "file") return fileContactSource(filePath);
  if (mode === "macos") return macosContactSource;

  // auto: system address book on macOS, manual file elsewhere.
  if (process.platform === "darwin") return macosContactSource;
  return fileContactSource(filePath);
}
