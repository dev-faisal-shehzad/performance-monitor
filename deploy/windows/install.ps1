# Installs performance-monitor as a per-user Scheduled Task: starts at logon and
# restarts if it exits (the Windows equivalent of launchd RunAtLoad+KeepAlive).
# Run on the CHILD'S PC, as that user, in PowerShell. No administrator needed.
#
#   powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1
#
$ErrorActionPreference = "Continue"

$TaskName   = "PerformanceMonitor"
$ProjectDir = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$Entry      = Join-Path $ProjectDir "src\index.js"
$LogDir     = Join-Path $ProjectDir "logs"
$Log        = Join-Path $LogDir "agent.log"

# Resolve node from PATH (nvm-windows puts the active version on PATH).
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw "node not found on PATH. Install Node.js (>=18) first." }

if (-not (Test-Path (Join-Path $ProjectDir "config.json"))) {
  Write-Warning "config.json not found - copy config.example.json to config.json and set server.ingestUrl (e.g. http://<parent-mac-name>.local:4000/api/v1/ingest) and the token first."
}
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

# Run through cmd so stdout/stderr are captured to logs\agent.log.
$inner  = '"{0}" "{1}" >> "{2}" 2>&1' -f $node, $Entry, $Log
$action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c $inner" -WorkingDirectory $ProjectDir
$trigger = New-ScheduledTaskTrigger -AtLogOn
# StartWhenAvailable + restart-on-exit ~= KeepAlive; no execution time limit.
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartInterval (New-TimeSpan -Minutes 1) -RestartCount 999 `
  -ExecutionTimeLimit ([TimeSpan]::Zero)

# Stop existing task before re-registering (handles update case)
try { Stop-ScheduledTask  -TaskName $TaskName -ErrorAction SilentlyContinue } catch {}
try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
try { Start-ScheduledTask -TaskName $TaskName } catch { Write-Host "  (task registered; will start at next logon if start failed)" }

Write-Host "Installed scheduled task '$TaskName' (starts at logon, restarts if it exits)."
Write-Host "  node:  $node"
Write-Host "  logs:  $Log"
Write-Host "  status: Get-ScheduledTask -TaskName $TaskName | Get-ScheduledTaskInfo"
Write-Host ""

# Windows needs no special OS permission for screenshots or notification reads,
# so the check should simply report OK. It also confirms node can run the agent.
Write-Host "Checking permissions / capture..."
& $node $Entry --check-perms
