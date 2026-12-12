import { getScreenTextSource } from "../screen-text/index.js";
import { readActiveWindow } from "./active-window.js";

// Captures the message a child is composing in a messaging app — the text of the
// FOCUSED editable field — via the OS Accessibility layer (the same path the
// screen-text collector uses). It reads only what is already rendered on screen
// and exposed to assistive tech, never an app's private store, so it keeps the
// project's "OS-surfaced data only" boundary.
//
// While the child types, the current draft is kept in sync_state (the "text is
// kept"). When the compose box goes empty again — the usual effect of pressing
// Enter/Send — the kept draft is recorded as a `typed_message` event, i.e. saved
// to the DB. This "cleared after a non-empty draft" signal is a heuristic: a
// draft deleted by hand (without sending) will also look like a send.
//
// Gated to `typedMessage.apps` (same messaging apps as focus capture / screen
// text) so it only reads a field in a monitored app, and self-throttled to
// `typedMessage.minSeconds`. Requires the macOS Accessibility permission;
// Windows needs none.
export const typedMessageCollector = {
  name: "typed-message",

  async collect({ repo, config, log = console }) {
    const cfg = config.typedMessage ?? {};
    if (cfg.enabled === false) return;

    const source = getScreenTextSource(config);
    if (!source?.readFocused) return; // unsupported platform / source: off

    try {
      // Cheap gate: only read the field when a configured app is in front.
      const win = await readActiveWindow({ log });
      if (!win) return;
      const apps = cfg.apps ?? config.screenText?.apps ?? [];
      const hay = `${win.owner?.name ?? ""} ${win.title ?? ""}`.toLowerCase();
      if (apps.length && !apps.some((a) => hay.includes(String(a).toLowerCase()))) return;

      const prev = repo.getState("typed_message_draft") ?? "";
      let meta = null;
      try { meta = JSON.parse(repo.getState("typed_message_draft_meta") || "null"); } catch { /* ignore */ }

      // Throttle only blocks updating the draft — NOT detecting a send.
      // When a pending draft exists we always read so we catch the box clearing
      // even if the full message was typed and sent within one throttle window.
      const minMs = (cfg.minSeconds ?? 5) * 1000;
      const last = repo.getState("last_typed_message_at");
      const throttled = last && Date.now() - new Date(last).getTime() < minMs;
      if (throttled && !prev) return;

      const res = await source.readFocused({ config, log });
      if (!res) return;

      const maxChars = cfg.maxChars ?? 4000;
      let draft = (res.value ?? "").trim();
      if (draft.length > maxChars) draft = draft.slice(0, maxChars);

      if (draft) {
        // Keep the LONGEST draft seen — if the user types fast and we miss chars,
        // we still emit the most complete version rather than a truncated early read.
        if (draft.length >= prev.length) {
          repo.setState("typed_message_draft", draft);
          repo.setState(
            "typed_message_draft_meta",
            JSON.stringify({ app: res.app || win.owner?.name || "unknown", title: win.title ?? "" })
          );
        }
        repo.setState("last_typed_message_at", new Date().toISOString());
        return;
      }

      // Compose box is empty. If a draft was kept, treat it as sent.
      if (prev) {
        repo.addEvent("typed_message", {
          app: meta?.app || res.app || win.owner?.name || "unknown",
          title: meta?.title || win.title || "",
          text: prev,
          chars: prev.length,
        });
        repo.setState("typed_message_draft", "");
        repo.setState("typed_message_draft_meta", "");
        repo.setState("last_typed_message_at", new Date().toISOString());
        log.info(`[collect:typed-message] ${meta?.app || res.app || "?"} — ${prev.length} chars`);
      }
    } catch (err) {
      log.error(`[collect:typed-message] ${err.message}`);
    }
  },
};
