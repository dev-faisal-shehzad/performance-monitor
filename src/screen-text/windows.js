import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

// Reads the VISIBLE text of the foreground window on Windows 10/11 via UI
// Automation (UIA) — the OS accessibility layer behind Narrator, the Windows
// counterpart of the macOS Accessibility API. It reads only what is rendered on
// screen and exposed to assistive tech; it never opens any app's files or store.
//
// Driven through Windows PowerShell (powershell.exe, present on every Win10/11),
// which loads the UIAutomationClient assemblies. Like the macOS source the walk
// is bounded (element cap + depth via an iterative stack) and time-boxed by an
// internal stopwatch (ms baked into the script); when the budget runs out it
// returns the text gathered so far (partial) instead of erroring. The outer
// execFile timeout is only a safety net above that budget.
//
// It walks the ContentView tree (TreeWalker.ContentViewWalker), which excludes
// purely structural elements (scrollbars, panes), so it captures text with much
// less chrome noise than a raw tree walk. For each content element it reads the
// Name, plus the ValuePattern value for text/edit controls.
//
// No special OS permission is required on Windows for an app to read the UIA tree
// of the interactive session (unlike macOS Accessibility).
function buildScript(deadlineMs, maxElements) {
  return `
$ErrorActionPreference='SilentlyContinue'
try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class FGWin { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }
"@
$res=[ordered]@{ ok=$false; app=''; text=''; elements=0; partial=$false }
$h=[FGWin]::GetForegroundWindow()
if($h -eq [IntPtr]::Zero){ $res.err='no-foreground'; $res|ConvertTo-Json -Compress; exit }
$root=[System.Windows.Automation.AutomationElement]::FromHandle($h)
if($root -eq $null){ $res.err='no-element'; $res|ConvertTo-Json -Compress; exit }
try { $res.app=$root.Current.Name } catch {}
try { $p=Get-Process -Id $root.Current.ProcessId -ErrorAction SilentlyContinue; if($p){ $res.app=$p.ProcessName } } catch {}

$deadline=${deadlineMs}
$maxEl=${maxElements}
$walker=[System.Windows.Automation.TreeWalker]::ContentViewWalker
$sw=[System.Diagnostics.Stopwatch]::StartNew()
$seen=New-Object 'System.Collections.Generic.HashSet[string]'
$texts=New-Object 'System.Collections.Generic.List[string]'
$stack=New-Object 'System.Collections.Generic.Stack[object]'
$stack.Push($root)
$count=0
$vp=[System.Windows.Automation.ValuePattern]::Pattern
function Take($s){
  if($s -and $s.Length -ge 2 -and $s.Length -le 2000){ $t=$s.Trim(); if($t.Length -ge 2 -and $seen.Add($t)){ [void]$texts.Add($t) } }
}
while($stack.Count -gt 0){
  if($sw.ElapsedMilliseconds -gt $deadline){ $res.partial=$true; break }
  if($count -gt $maxEl){ $res.partial=$true; break }
  $el=$stack.Pop(); $count++
  try { Take $el.Current.Name } catch {}
  try { $o=$null; if($el.TryGetCurrentPattern($vp,[ref]$o)){ Take $o.Current.Value } } catch {}
  try { $c=$walker.GetFirstChild($el); while($c -ne $null){ $stack.Push($c); $c=$walker.GetNextSibling($c) } } catch {}
}
$res.ok=$true; $res.elements=$count; $res.text=[string]::Join("\`n",$texts)
$res|ConvertTo-Json -Compress
`;
}

// Reads only the FOCUSED element's current value via UIA (the message being
// composed) — the Windows counterpart of the macOS focused-field read. One
// FocusedElement lookup + ValuePattern read, far cheaper than the full walk.
function buildFocusedScript() {
  return `
$ErrorActionPreference='SilentlyContinue'
try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$res=[ordered]@{ ok=$false; app=''; value='' }
$el=[System.Windows.Automation.AutomationElement]::FocusedElement
if($el -ne $null){
  try { $p=Get-Process -Id $el.Current.ProcessId -ErrorAction SilentlyContinue; if($p){ $res.app=$p.ProcessName } } catch {}
  $vp=[System.Windows.Automation.ValuePattern]::Pattern
  try { $o=$null; if($el.TryGetCurrentPattern($vp,[ref]$o)){ $res.value=$o.Current.Value } } catch {}
  if(-not $res.value){ try { $res.value=$el.Current.Name } catch {} }
  $res.ok=$true
}
$res|ConvertTo-Json -Compress
`;
}

export const windowsScreenTextSource = {
  // The focused field's text (what is being typed) — { app, value } or null.
  async readFocused({ config, log = console } = {}) {
    const outerMs = config?.typedMessage?.timeoutMs ?? 5000;
    const b64 = Buffer.from(buildFocusedScript(), "utf16le").toString("base64");
    try {
      const { stdout } = await execFileP(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", b64],
        { timeout: outerMs, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, windowsHide: true }
      );
      const out = JSON.parse(stdout.trim() || "{}");
      if (!out.ok) return null;
      return { app: out.app ?? "", value: out.value ?? "" };
    } catch (err) {
      log?.warn?.(`[typed-text:windows] ${err.killed ? "hard timeout" : err.message}`);
      return null;
    }
  },

  // Returns { app, text, partial } or null when the tree could not be read at all.
  async read({ config, log = console } = {}) {
    const outerMs = config?.screenText?.timeoutMs ?? 10000;
    const innerMs = Math.max(2000, outerMs - 2500);
    const maxElements = config?.screenText?.maxElements ?? 8000;
    // Pass the script as a UTF-16LE base64 -EncodedCommand to avoid all quoting issues.
    const b64 = Buffer.from(buildScript(innerMs, maxElements), "utf16le").toString("base64");
    try {
      const { stdout } = await execFileP(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", b64],
        { timeout: outerMs, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024, windowsHide: true }
      );
      const out = JSON.parse(stdout.trim() || "{}");
      if (!out.ok) return null;
      if (out.partial) log?.warn?.(`[screen-text:windows] partial (budget hit after ${out.elements} elements)`);
      return { app: out.app ?? "", text: out.text ?? "", partial: !!out.partial };
    } catch (err) {
      log?.warn?.(`[screen-text:windows] ${err.killed ? "hard timeout" : err.message}`);
      return null;
    }
  },
};
