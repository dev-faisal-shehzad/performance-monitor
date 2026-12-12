import activeWindow from "active-win";

// Reads the foreground window (owner app + title) via the OS. On macOS,
// active-win refuses to run at all unless the process has the Screen Recording
// permission — the helper binary exits and the call throws "Command failed:
// .../active-win/main". Without that grant we fall back to active-win's
// `screenRecordingPermission:false` mode, which still returns the owning app
// (owner.name) and bounds, just with an empty title. That keeps app-usage and
// focus capture working instead of failing every collect tick.
//
// We remember the fallback ("app-only") for the process lifetime so we don't pay
// for a guaranteed-to-fail call on every tick, and warn once instead of spamming.
let appOnly = false;
let warned = false;

export async function readActiveWindow({ log = console } = {}) {
  if (appOnly) return activeWindow({ screenRecordingPermission: false });

  try {
    return await activeWindow();
  } catch (err) {
    let win;
    try {
      win = await activeWindow({ screenRecordingPermission: false });
    } catch {
      throw err; // genuine failure (unsupported platform, X11 missing, ...)
    }
    appOnly = true;
    if (!warned) {
      warned = true;
      log.warn?.(
        "[active-win] Screen Recording permission is missing — recording the app only (window titles stay empty). " +
          "Grant it to the agent's node binary and restart: npm run grant"
      );
    }
    return win;
  }
}
