import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

// Reads the VISIBLE text of the frontmost app via the macOS Accessibility API
// (the same accessibility tree a screen reader uses) through JXA / System Events.
// This reads only what is rendered on screen and exposed to assistive tech — it
// never opens any app's files, database or private storage. It is the text
// equivalent of the screenshot collector.
//
// Requires the "Accessibility" permission (System Settings → Privacy & Security →
// Accessibility) for the agent's node binary; without it read() -> null.
//
// Walking the tree is many Apple-event round trips and is slow for complex apps
// (Electron windows expose thousands of elements), so the walk is bounded three
// ways: a per-element cap, a depth cap, and an INTERNAL time budget (argv[0] ms).
// When the budget runs out it returns the text gathered so far rather than
// erroring — partial on-screen text is still useful. The outer execFile timeout
// is only a safety net above that budget.
const JXA = `
function run(argv) {
  const deadlineMs = Number(argv && argv[0]) || 6000;
  const started = Date.now();
  const outOfTime = () => Date.now() - started > deadlineMs;

  const se = Application('System Events');
  let proc;
  try { proc = se.applicationProcesses.whose({ frontmost: true })[0]; } catch (e) { return JSON.stringify({ ok: false, err: 'no-frontmost' }); }
  if (!proc) return JSON.stringify({ ok: false, err: 'no-frontmost' });

  let app = '';
  try { app = proc.name(); } catch (e) {}

  const MAX_DEPTH = 22;
  const MAX_ELEMENTS = 8000;
  const texts = [];
  const seen = Object.create(null);
  let visited = 0;
  let timedOut = false;

  function take(s) {
    if (typeof s !== 'string') return;
    const t = s.trim();
    if (t.length < 2 || t.length > 2000) return;
    if (seen[t]) return;
    seen[t] = 1;
    texts.push(t);
  }

  function walk(el, depth) {
    if (depth > MAX_DEPTH || visited > MAX_ELEMENTS) return;
    if ((visited & 15) === 0 && outOfTime()) { timedOut = true; return; }
    visited++;
    // A static text's content is in value; labels/buttons carry it in
    // description. Prefer value, fall back to description.
    let got = false;
    try { const v = el.value(); if (typeof v === 'string') { take(v); got = true; } } catch (e) {}
    if (!got) { try { take(el.description()); } catch (e) {} }
    let kids;
    try { kids = el.uiElements(); } catch (e) { return; }
    const n = kids.length;
    for (let i = 0; i < n; i++) {
      if (timedOut || visited > MAX_ELEMENTS) break;
      walk(kids[i], depth + 1);
    }
  }

  try { walk(proc, 0); } catch (e) {}
  return JSON.stringify({ ok: true, app, text: texts.join('\\n'), elements: visited, partial: timedOut });
}
`;

// Reads only the FOCUSED editable element's current value (the message the child
// is composing) via the same Accessibility API. Much lighter than the full tree
// walk: one attribute lookup. Used by the typed-message collector to keep a draft
// and record it when the compose box clears (i.e. the message was sent).
const FOCUSED_JXA = `
function run() {
  const se = Application('System Events');
  let proc;
  try { proc = se.applicationProcesses.whose({ frontmost: true })[0]; } catch (e) { return JSON.stringify({ ok: false }); }
  if (!proc) return JSON.stringify({ ok: false });
  let app = '';
  try { app = proc.name(); } catch (e) {}
  let value = '';

  function tryValue(el) {
    if (!el) return '';
    try { const v = el.value(); if (typeof v === 'string' && v.trim()) return v; } catch (e) {}
    return '';
  }

  try {
    const el = proc.attributes.byName('AXFocusedUIElement').value();
    if (el) {
      // 1. Direct value — works for native apps and simple web inputs.
      value = tryValue(el);

      // 2. Chrome / Electron web content: contenteditable divs may expose the
      //    text via a nested AXStaticText or AXTextField child rather than the
      //    focused element's own value attribute.
      if (!value.trim()) {
        try {
          const kids = el.uiElements();
          for (let i = 0; i < Math.min(kids.length, 20); i++) {
            const v = tryValue(kids[i]);
            if (v) { value = v; break; }
          }
        } catch (e) {}
      }

      // 3. Fall back: look for a focused element one level deeper (Chrome
      //    sometimes nests the real editable inside a web area or group).
      if (!value.trim()) {
        try {
          const inner = el.attributes.byName('AXFocusedUIElement').value();
          if (inner) value = tryValue(inner);
        } catch (e) {}
      }
    }
  } catch (e) {}
  return JSON.stringify({ ok: true, app, value });
}
`;

export const macosScreenTextSource = {
  // The focused field's text (what is being typed) — { app, value } or null.
  async readFocused({ config, log = console } = {}) {
    const outerMs = config?.typedMessage?.timeoutMs ?? 5000;
    try {
      const { stdout } = await execFileP(
        "osascript",
        ["-l", "JavaScript", "-e", FOCUSED_JXA],
        { timeout: outerMs, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024 }
      );
      const out = JSON.parse(stdout.trim() || "{}");
      if (!out.ok) return null;
      return { app: out.app ?? "", value: out.value ?? "" };
    } catch (err) {
      log?.warn?.(`[typed-text:macos] ${err.killed ? "hard timeout" : err.message}`);
      return null;
    }
  },

  // Returns { app, text, partial } or null when the tree could not be read at all
  // (no Accessibility permission, nothing focused, or the outer timeout fired).
  async read({ config, log = console } = {}) {
    const outerMs = config?.screenText?.timeoutMs ?? 10000;
    const innerMs = Math.max(2000, outerMs - 2500); // leave headroom for osascript startup + serialization
    try {
      const { stdout } = await execFileP(
        "osascript",
        ["-l", "JavaScript", "-e", JXA, String(innerMs)],
        { timeout: outerMs, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024 }
      );
      const out = JSON.parse(stdout.trim() || "{}");
      if (!out.ok) return null;
      if (out.partial) log?.warn?.(`[screen-text:macos] partial (time budget hit after ${out.elements} elements)`);
      return { app: out.app ?? "", text: out.text ?? "", partial: !!out.partial };
    } catch (err) {
      // Outer timeout, permission denied, or JXA error — signal "no read".
      log?.warn?.(`[screen-text:macos] ${err.killed ? "hard timeout" : err.message}`);
      return null;
    }
  },
};
