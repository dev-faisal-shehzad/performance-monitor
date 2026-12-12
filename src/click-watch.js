import { spawn } from "node:child_process";

// Cross-platform global click watcher. There is no portable Node API for global
// mouse events, so we run a tiny long-lived OS helper that polls the mouse state
// and prints a line each time a button goes down; we read its stdout. It reads
// only the OS pointer state, keeping the project's "OS-surfaced data only"
// boundary. On any other platform this returns a no-op handle so callers need no
// branching.
//
//  - macOS: osascript/JXA polls NSEvent.pressedMouseButtons (a plain query — no
//    extra permission needed).
//  - Windows 10/11: PowerShell polls GetAsyncKeyState for the left/right/middle
//    buttons (no message loop and no extra permission needed).
const MAC_JXA = `
ObjC.import("AppKit");
const out = $.NSFileHandle.fileHandleWithStandardOutput;
let prev = 0;
while (true) {
  const b = $.NSEvent.pressedMouseButtons;
  if (b !== 0 && prev === 0) out.writeData($("click\\n").dataUsingEncoding($.NSUTF8StringEncoding));
  prev = b;
  delay(0.05);
}
`;

const WIN_PS = `
$ErrorActionPreference='SilentlyContinue'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class GMouse {
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
}
"@
$out=[Console]::Out
$prev=$false
while($true){
  $down = ((([GMouse]::GetAsyncKeyState(1) -band 0x8000) -ne 0) -or (([GMouse]::GetAsyncKeyState(2) -band 0x8000) -ne 0) -or (([GMouse]::GetAsyncKeyState(4) -band 0x8000) -ne 0))
  if($down -and -not $prev){ $out.WriteLine('click'); $out.Flush() }
  $prev=$down
  Start-Sleep -Milliseconds 50
}
`;

const RESTART_MS = 2000;

// The helper command for this platform, or null when unsupported.
function helperSpec() {
  if (process.platform === "darwin") {
    return { cmd: "osascript", args: ["-l", "JavaScript", "-e", MAC_JXA], opts: { stdio: ["ignore", "pipe", "ignore"] } };
  }
  if (process.platform === "win32") {
    // Pass the script as a UTF-16LE base64 -EncodedCommand to avoid quoting issues.
    const b64 = Buffer.from(WIN_PS, "utf16le").toString("base64");
    return {
      cmd: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-EncodedCommand", b64],
      opts: { stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
    };
  }
  return null;
}

export function startClickWatcher({ onMouseDown, log = console } = {}) {
  const spec = helperSpec();
  if (!spec || typeof onMouseDown !== "function") return { stop() {} };

  let child = null;
  let stopped = false;
  let restartTimer = null;

  const start = () => {
    if (stopped) return;
    child = spawn(spec.cmd, spec.args, spec.opts);
    child.stdout.setEncoding("utf8");

    let buf = "";
    child.stdout.on("data", (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line === "click") {
          try {
            onMouseDown();
          } catch (err) {
            log.error?.(`[click-watch] ${err.message}`);
          }
        }
      }
    });

    child.on("error", (err) => log.error?.(`[click-watch] ${err.message}`));
    // The helper can be killed (e.g. by a security agent); bring it back.
    child.on("exit", () => {
      if (stopped) return;
      restartTimer = setTimeout(start, RESTART_MS);
      restartTimer.unref?.();
    });
  };

  start();

  return {
    stop() {
      stopped = true;
      if (restartTimer) clearTimeout(restartTimer);
      try { child?.kill(); } catch { /* ignore */ }
    },
  };
}
