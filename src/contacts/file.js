import { readFileSync, existsSync } from "node:fs";

// Reads contacts from a JSON file — the manual/portable source (Linux has no
// single system address book) and the testing hook. Accepts either
// [{ name, handles:[{type,value}] }] or [{ name, phones:[], emails:[] }].
export function fileContactSource(path) {
  return {
    async read(log = console) {
      try {
        if (!existsSync(path)) return null; // no file -> "no read", not "empty"
        const data = JSON.parse(readFileSync(path, "utf8"));
        return Array.isArray(data) ? data.map(normalizeContact).filter(Boolean) : null;
      } catch (err) {
        log?.error?.(`[contacts:file] ${err.message}`);
        return null;
      }
    },
  };
}

export function normalizeContact(raw) {
  if (!raw) return null;
  const name = (raw.name || "").trim();
  let handles = Array.isArray(raw.handles) ? raw.handles.slice() : [];
  if (handles.length === 0) {
    for (const p of raw.phones || []) handles.push({ type: "phone", value: p });
    for (const e of raw.emails || []) handles.push({ type: "email", value: e });
  }
  return { name, handles };
}
