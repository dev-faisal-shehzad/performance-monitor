import { existsSync, copyFileSync, rmSync } from "node:fs";
import { homedir, tmpdir, platform } from "node:os";
import { join } from "node:path";
import { execFile, execFileSync } from "node:child_process";

const MAC_NOTIF_DB = join(homedir(), "Library/Group Containers/group.com.apple.usernoted/db2/db");

// The System Settings panes to open for each macOS permission.
const SETTINGS_URL = {
  full_disk_access: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
  screen_recording: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
};

// Minimal JXA that reads the accessibility tree of the frontmost process. It
// succeeds only when Accessibility is granted; otherwise osascript errors.
const AX_PROBE = `
function run() {
  const se = Application('System Events');
  const p = se.applicationProcesses.whose({ frontmost: true })[0];
  return String(p.uiElements().length >= 0);
}
`;

// Can we read on-screen text via the Accessibility API? That is what the
// screen-text collector needs; macOS blocks the accessibility tree without the
// Accessibility permission.
async function checkAccessibility() {
  const r = { capability: "accessibility", label: "Accessibility", status: "unknown", detail: "" };
  if (platform() !== "darwin") return { ...r, status: "n/a", detail: "macOS only" };
  try {
    const { promisify } = await import("node:util");
    const execFileP = promisify(execFile);
    await execFileP("osascript", ["-l", "JavaScript", "-e", AX_PROBE], { timeout: 8000, killSignal: "SIGKILL" });
    return { ...r, status: "ok", detail: "On-screen text and typed messages (accessibility tree) are readable" };
  } catch (err) {
    if (err.killed) return { ...r, status: "partial", detail: "Accessibility probe timed out — try again" };
    return {
      ...r,
      status: "denied",
      detail: "Can't read on-screen text or typed messages — grant Accessibility to the agent's node binary, then restart it",
    };
  }
}

// Can we read the macOS Notification Center DB? That read is exactly what the
// notification collector needs, and macOS blocks it without Full Disk Access.
function checkFullDiskAccess() {
  const r = { capability: "full_disk_access", label: "Full Disk Access", status: "unknown", detail: "" };
  if (platform() !== "darwin") return { ...r, status: "n/a", detail: "macOS only" };
  if (!existsSync(MAC_NOTIF_DB)) return { ...r, detail: "Notification database not found on this machine" };

  const tmp = join(tmpdir(), `guardian-perm-${process.pid}.db`);
  try {
    copyFileSync(MAC_NOTIF_DB, tmp);
    return { ...r, status: "ok", detail: "Notification database is readable" };
  } catch {
    return {
      ...r,
      status: "denied",
      detail: "Can't read notifications — grant Full Disk Access to the agent's node binary, then restart it",
    };
  } finally {
    try { rmSync(tmp, { force: true }); } catch {}
  }
}

// Screen Recording drives both the screenshots and the window titles. We prove
// it two ways: a capture must actually return an image, and (on macOS) a window
// title must be readable — titles come back empty without Screen Recording.
async function checkScreenRecording() {
  const r = { capability: "screen_recording", label: "Screen Recording", status: "unknown", detail: "" };

  try {
    const screenshot = (await import("screenshot-desktop")).default;
    const buf = await screenshot({ format: "jpg" });
    if (!buf || buf.length < 1024) {
      return { ...r, status: "denied", detail: "Screen capture returned no image — grant Screen Recording, then restart" };
    }
  } catch (err) {
    return { ...r, status: "denied", detail: `Screen capture failed (${err.message}) — grant Screen Recording, then restart` };
  }

  if (platform() !== "darwin") return { ...r, status: "ok", detail: "Screen capture works" };

  try {
    const activeWindow = (await import("active-win")).default;
    const win = await activeWindow();
    if (win && (win.title ?? "") !== "") {
      return { ...r, status: "ok", detail: "Capture works and window titles are readable" };
    }
    return {
      ...r,
      status: "partial",
      detail: "Capture works but no window title was read — Screen Recording may be missing (or nothing titled is focused)",
    };
  } catch (err) {
    return { ...r, status: "partial", detail: `Capture works but could not read the active window (${err.message})` };
  }
}

const BAD = new Set(["denied", "partial"]);

// Runs the permission checks, records one `permission_check` event (so the
// dashboard can flag a problem), and prints a loud warning for anything missing.
// Returns the results array. Never throws into the caller.
export async function checkPermissions({ repo, log = console } = {}) {
  let results = [];
  try {
    results = [checkFullDiskAccess(), await checkScreenRecording(), await checkAccessibility()];
  } catch (err) {
    log.error?.(`[permissions] check failed: ${err.message}`);
    return results;
  }

  for (const x of results) if (BAD.has(x.status) && SETTINGS_URL[x.capability]) x.settingsUrl = SETTINGS_URL[x.capability];
  repo?.addEvent?.("permission_check", {
    platform: platform(), nodePath: process.execPath, checkedAt: new Date().toISOString(), results,
  });

  const bad = results.filter((x) => BAD.has(x.status));
  if (bad.length === 0) {
    log.info?.(`[permissions] ok — ${results.map((x) => x.label).join(", ")} granted`);
  } else {
    const lines = bad.map((x) => `   • ${x.label}: ${x.detail}`).join("\n");
    log.warn?.(`\n⚠️  PERMISSION NEEDED — some collectors can't capture:\n${lines}\n   Run 'npm run grant' on this Mac, or open System Settings → Privacy & Security, then restart the agent.\n`);
  }
  return results;
}

// Does everything a one-click grant legitimately can on macOS: copies the agent's
// node path to the clipboard, opens both Privacy panes, and triggers the Screen
// Recording prompt by capturing once. Apple still requires the human to flip the
// final switches — no app can do that, by design. macOS only.
export async function grantHelp({ log = console } = {}) {
  if (platform() !== "darwin") {
    log.info?.("[grant] No special OS permission is needed on this platform.");
    return;
  }
  const nodePath = process.execPath;
  try { execFileSync("pbcopy", [], { input: nodePath }); log.info?.(`[grant] Copied node path to clipboard.`); } catch {}
  for (const url of [SETTINGS_URL.full_disk_access, SETTINGS_URL.screen_recording, SETTINGS_URL.accessibility]) {
    try { execFile("open", [url]); } catch {}
  }
  try { const screenshot = (await import("screenshot-desktop")).default; await screenshot({ format: "jpg" }); } catch {}

  log.info?.(`
Three panes just opened. Grant all three to Node, then restart the agent:

  1) Full Disk Access  — click +, press Cmd+Shift+G, paste (already copied):
       ${nodePath}
  2) Screen Recording  — switch Node on (allow the prompt if it appears).
  3) Accessibility     — click +, add the same node path, switch it on
       (needed to read on-screen text and typed messages from messaging apps).

Then restart:  launchctl kickstart -k gui/$(id -u)/ai.guardian.agent   (or rerun 'npm start')
`);
}
