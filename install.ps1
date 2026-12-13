# Performance Monitor — Windows one-command installer
# Run in PowerShell (no admin needed):
#
#   irm https://github.com/dev-faisal-shehzad/performance-monitor/releases/latest/download/install.ps1 | iex
#
# Or with config pre-filled:
#   $env:PM_INGEST_URL="https://your-receiver.vercel.app/api/v1/ingest"
#   $env:PM_TOKEN="your-token-here"
#   irm https://github.com/dev-faisal-shehzad/performance-monitor/releases/latest/download/install.ps1 | iex

$ErrorActionPreference = "Continue"

$Repo       = "dev-faisal-shehzad/performance-monitor"
$InstallDir = "$env:USERPROFILE\.performance-monitor"
$TaskName   = "PerformanceMonitor"

Write-Host "=== Performance Monitor Installer (Windows) ===" -ForegroundColor Cyan

# ── Node.js check ─────────────────────────────────────────────────────────────
$node = (Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $node) {
  Write-Host "ERROR: Node.js not found. Install Node 18+ from https://nodejs.org" -ForegroundColor Red
  exit 1
}
$nodeVer = (node -e "process.stdout.write(process.version)")
Write-Host "  → Using Node $nodeVer at $node"

# ── Git check ─────────────────────────────────────────────────────────────────
$git = (Get-Command git -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $git) {
  Write-Host "ERROR: git not found. Install from https://git-scm.com" -ForegroundColor Red
  exit 1
}

# ── Latest release tag ────────────────────────────────────────────────────────
Write-Host "  → Fetching latest release..."
$release = Invoke-RestMethod "https://api.github.com/repos/$Repo/releases/latest"
$tag = $release.tag_name
Write-Host "  → Latest release: $tag"

# ── Clone or update ───────────────────────────────────────────────────────────
if (Test-Path $InstallDir) {
  Write-Host "  → Updating existing install at $InstallDir"
  Push-Location $InstallDir
  git fetch --tags --quiet
  git checkout $tag --quiet 2>$null
  Pop-Location
} else {
  Write-Host "  → Installing to $InstallDir"
  git clone --depth 1 --branch $tag "https://github.com/$Repo.git" $InstallDir --quiet
}

# ── Dependencies ──────────────────────────────────────────────────────────────
Write-Host "  → Installing dependencies..."
Push-Location $InstallDir
npm install --silent
if (Test-Path "vercel-receiver\package.json") {
  Push-Location vercel-receiver; npm install --silent; Pop-Location
}
Pop-Location

# ── Config ────────────────────────────────────────────────────────────────────
$configPath = Join-Path $InstallDir "config.json"
if (-not (Test-Path $configPath)) {
  Copy-Item (Join-Path $InstallDir "config.example.json") $configPath
  Write-Host "  → Created config.json from template"

  $deviceId    = ($env:COMPUTERNAME).ToLower() -replace '[^a-z0-9-]', ''
  $deviceLabel = $env:COMPUTERNAME

  $ingestUrl = $env:PM_INGEST_URL
  $token     = $env:PM_TOKEN

  if ($ingestUrl -and $token) {
    $cfg = Get-Content $configPath | ConvertFrom-Json
    $cfg.deviceId    = $deviceId
    $cfg.deviceLabel = $deviceLabel
    $cfg.server.ingestUrl      = $ingestUrl
    $cfg.server.assetUploadUrl = $ingestUrl -replace '/ingest$', '/assets'
    $cfg.server.enrollmentToken = $token
    if ($env:SUPABASE_URL)      { $cfg | Add-Member -Force -NotePropertyName supabaseUrl      -NotePropertyValue $env:SUPABASE_URL }
    if ($env:SUPABASE_ANON_KEY) { $cfg | Add-Member -Force -NotePropertyName supabaseAnonKey  -NotePropertyValue $env:SUPABASE_ANON_KEY }
    $cfg | ConvertTo-Json -Depth 10 | Set-Content $configPath
    Write-Host "  → Config set: ingestUrl=$ingestUrl, deviceId=$deviceId"
  } else {
    Write-Host ""
    Write-Host "  ⚠  Edit $configPath and set:" -ForegroundColor Yellow
    Write-Host "       server.ingestUrl      — your Vercel receiver URL + /api/v1/ingest"
    Write-Host "       server.enrollmentToken — your PM_TOKEN"
    Write-Host "       deviceId / deviceLabel — unique name for this machine"
    Write-Host ""
  }
} else {
  Write-Host "  → config.json already exists — skipping"
}

# ── Install as Scheduled Task (always, auto-starts at login) ─────────────────
Write-Host ""
Write-Host "  Installing background service (auto-starts at login)..." -ForegroundColor Cyan
if ($true) {
  $entry  = Join-Path $InstallDir "src\index.js"
  $logDir = Join-Path $InstallDir "logs"
  $log    = Join-Path $logDir "agent.log"
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null

  $inner   = "`"$node`" `"$entry`" >> `"$log`" 2>&1"
  $action  = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c $inner" -WorkingDirectory $InstallDir
  $trigger = New-ScheduledTaskTrigger -AtLogOn
  $settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -RestartInterval (New-TimeSpan -Minutes 1) -RestartCount 999 `
    -ExecutionTimeLimit ([TimeSpan]::Zero)

  # Stop and unregister existing task before reinstalling (handles update)
  try { Stop-ScheduledTask       -TaskName $TaskName -ErrorAction SilentlyContinue } catch {}
  try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  try { Start-ScheduledTask -TaskName $TaskName } catch { Write-Host "  (task registered; will start at next logon)" }
  Write-Host "  ✓ Service installed — starts automatically at every login" -ForegroundColor Green
}

# ── Install global `pm` command ───────────────────────────────────────────────
$PmDir = "$env:USERPROFILE\.local\bin"
New-Item -ItemType Directory -Force -Path $PmDir | Out-Null
$PmScript = Join-Path $PmDir "pm.ps1"
Set-Content $PmScript "#!/usr/bin/env pwsh`nnode `"$InstallDir\src\pm.js`" @args"
$PmBat = Join-Path $PmDir "pm.bat"
Set-Content $PmBat "@echo off`nnode `"$InstallDir\src\pm.js`" %*"

# Add to user PATH if not already there
$userPath = [Environment]::GetEnvironmentVariable("PATH", "User")
if ($userPath -notlike "*$PmDir*") {
  [Environment]::SetEnvironmentVariable("PATH", "$PmDir;$userPath", "User")
  Write-Host "  → Added $PmDir to user PATH"
}
$env:PATH = "$PmDir;$env:PATH"
Write-Host "  → Installed global command: pm" -ForegroundColor Green

Write-Host ""
Write-Host "=== Done! ===" -ForegroundColor Green
Write-Host "  Install dir : $InstallDir"
Write-Host "  Config      : $configPath"
Write-Host ""
Write-Host "  Commands (open a new terminal first):" -ForegroundColor Cyan
Write-Host "    pm status          — sync status + event counts"
Write-Host "    pm messages        — view typed messages"
Write-Host "    pm sync            — push data to server now"
Write-Host "    pm service start   — start background service"
Write-Host "    pm config          — show config"
Write-Host "    pm help            — all commands"
Write-Host ""
Write-Host "  Or run manually: cd $InstallDir; npm start"
