# Performance Monitor - Windows one-command installer
# Run in PowerShell (no admin needed):
#
#   irm https://github.com/dev-faisal-shehzad/performance-monitor/releases/latest/download/install.ps1 | iex
#
# Or with config pre-filled:
#   $env:GUARDIAN_INGEST_URL="https://your-receiver.vercel.app/api/v1/ingest"
#   $env:GUARDIAN_TOKEN="your-token-here"
#   $env:SUPABASE_URL="https://your-project.supabase.co"
#   $env:SUPABASE_ANON_KEY="sb_publishable_..."
#   irm https://github.com/dev-faisal-shehzad/performance-monitor/releases/latest/download/install.ps1 | iex

$ErrorActionPreference = "Continue"

$Repo       = "dev-faisal-shehzad/performance-monitor"
$InstallDir = "$env:USERPROFILE\.performance-monitor"
$TaskName   = "PerformanceMonitor"

Write-Host "=== Performance Monitor Installer (Windows) ===" -ForegroundColor Cyan

# -- Node.js check -------------------------------------------------------------
$node = (Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $node) {
  Write-Host "ERROR: Node.js not found. Install Node 18+ from https://nodejs.org" -ForegroundColor Red
  exit 1
}
$nodeVer = (node -e "process.stdout.write(process.version)")
Write-Host "  > Using Node $nodeVer at $node"

# -- Git check -----------------------------------------------------------------
$git = (Get-Command git -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $git) {
  Write-Host "ERROR: git not found. Install from https://git-scm.com" -ForegroundColor Red
  exit 1
}

# -- Latest release tag --------------------------------------------------------
Write-Host "  > Fetching latest release..."
$release = Invoke-RestMethod "https://api.github.com/repos/$Repo/releases/latest"
$tag = $release.tag_name
Write-Host "  > Latest release: $tag"

# -- Clone or update -----------------------------------------------------------
if (Test-Path $InstallDir) {
  Write-Host "  > Updating existing install at $InstallDir"
  Push-Location $InstallDir
  git fetch --tags --quiet
  git checkout $tag --quiet 2>$null
  Pop-Location
} else {
  Write-Host "  > Installing to $InstallDir"
  git clone --depth 1 --branch $tag "https://github.com/$Repo.git" $InstallDir --quiet
}

# -- Dependencies --------------------------------------------------------------
Write-Host "  > Installing dependencies..."
Push-Location $InstallDir
npm install --silent
Pop-Location

# -- Config --------------------------------------------------------------------
$configPath = Join-Path $InstallDir "config.json"
if (-not (Test-Path $configPath)) {
  Copy-Item (Join-Path $InstallDir "config.example.json") $configPath
  Write-Host "  > Created config.json from template"

  $deviceId    = ($env:COMPUTERNAME).ToLower() -replace '[^a-z0-9-]', ''
  $deviceLabel = $env:COMPUTERNAME

  $ingestUrl = $env:GUARDIAN_INGEST_URL
  $token     = $env:GUARDIAN_TOKEN

  if ($ingestUrl -and $token) {
    $cfg = Get-Content $configPath -Raw | ConvertFrom-Json
    $cfg.deviceId    = $deviceId
    $cfg.deviceLabel = $deviceLabel
    $cfg.server.ingestUrl       = $ingestUrl
    $cfg.server.assetUploadUrl  = $ingestUrl -replace '/ingest$', '/assets'
    $cfg.server.enrollmentToken = $token
    if ($env:SUPABASE_URL)      { $cfg | Add-Member -Force -NotePropertyName supabaseUrl     -NotePropertyValue $env:SUPABASE_URL }
    if ($env:SUPABASE_ANON_KEY) { $cfg | Add-Member -Force -NotePropertyName supabaseAnonKey -NotePropertyValue $env:SUPABASE_ANON_KEY }
    $json = $cfg | ConvertTo-Json -Depth 10
    [System.IO.File]::WriteAllText($configPath, $json, [System.Text.UTF8Encoding]::new($false))
    Write-Host "  > Config set: ingestUrl=$ingestUrl, deviceId=$deviceId"
  } else {
    Write-Host ""
    Write-Host "  WARNING: Edit $configPath and set:" -ForegroundColor Yellow
    Write-Host "       server.ingestUrl      -- your Vercel receiver URL + /api/v1/ingest"
    Write-Host "       server.enrollmentToken -- your GUARDIAN_TOKEN"
    Write-Host "       deviceId / deviceLabel -- unique name for this machine"
    Write-Host ""
  }
} else {
  # Update Supabase keys even if config already exists
  if ($env:SUPABASE_URL -or $env:SUPABASE_ANON_KEY) {
    $cfg = Get-Content $configPath -Raw | ConvertFrom-Json
    if ($env:SUPABASE_URL)      { $cfg | Add-Member -Force -NotePropertyName supabaseUrl     -NotePropertyValue $env:SUPABASE_URL }
    if ($env:SUPABASE_ANON_KEY) { $cfg | Add-Member -Force -NotePropertyName supabaseAnonKey -NotePropertyValue $env:SUPABASE_ANON_KEY }
    $json = $cfg | ConvertTo-Json -Depth 10
    [System.IO.File]::WriteAllText($configPath, $json, [System.Text.UTF8Encoding]::new($false))
  }
  Write-Host "  > config.json already exists -- skipping"
}

# -- Auto-start: Startup folder + Registry run key (always, no admin needed) ---
Write-Host ""
Write-Host "  Installing auto-start service..." -ForegroundColor Cyan

$entry  = Join-Path $InstallDir "src\index.js"
$logDir = Join-Path $InstallDir "logs"
$log    = Join-Path $logDir "agent.log"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

# 1. Startup folder BAT (runs at every login, no admin)
$startupDir = [Environment]::GetFolderPath("Startup")
$batPath    = Join-Path $startupDir "PerformanceMonitor.bat"
$batContent = "@echo off`r`ncd /d `"$InstallDir`"`r`nstart /min `"PerformanceMonitor`" `"$node`" `"$entry`" >> `"$log`" 2>&1"
[System.IO.File]::WriteAllText($batPath, $batContent, [System.Text.Encoding]::ASCII)
Write-Host "  OK Startup folder shortcut created" -ForegroundColor Green

# 2. Registry HKCU Run key (most reliable no-admin auto-start)
$regCmd = "`"$node`" `"$entry`""
try {
  Set-ItemProperty -Path "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run" `
    -Name $TaskName -Value $regCmd -ErrorAction Stop
  Write-Host "  OK Registry run key set (HKCU\Run\$TaskName)" -ForegroundColor Green
} catch {
  Write-Host "  - Registry run key skipped: $_" -ForegroundColor Yellow
}

# 3. Scheduled Task with auto-restart (bonus — only if admin, tolerates failure)
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]"Administrator"
)
if ($isAdmin) {
  try {
    $inner    = "`"$node`" `"$entry`" >> `"$log`" 2>&1"
    $action   = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c $inner" -WorkingDirectory $InstallDir
    $trigger  = New-ScheduledTaskTrigger -AtLogOn
    $settings = New-ScheduledTaskSettingsSet `
      -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
      -RestartInterval (New-TimeSpan -Minutes 1) -RestartCount 999 `
      -ExecutionTimeLimit ([TimeSpan]::Zero)
    try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force -ErrorAction Stop | Out-Null
    Write-Host "  OK Scheduled Task installed (auto-restarts on crash)" -ForegroundColor Green
  } catch {
    Write-Host "  - Scheduled Task skipped (Startup folder + Registry will handle it)" -ForegroundColor Yellow
  }
}

# Start agent now in background
Start-Process "cmd.exe" -ArgumentList "/c `"$batPath`"" -WindowStyle Hidden

# -- Install global pm command -------------------------------------------------
$PmDir = "$env:USERPROFILE\.local\bin"
New-Item -ItemType Directory -Force -Path $PmDir | Out-Null
$PmBat = Join-Path $PmDir "pm.bat"
Set-Content $PmBat "@echo off`r`nnode `"$InstallDir\src\pm.js`" %*" -Encoding ASCII
$PmPs1 = Join-Path $PmDir "pm.ps1"
Set-Content $PmPs1 "node `"$InstallDir\src\pm.js`" @args" -Encoding ASCII

$userPath = [Environment]::GetEnvironmentVariable("PATH", "User")
if ($userPath -notlike "*$PmDir*") {
  [Environment]::SetEnvironmentVariable("PATH", "$PmDir;$userPath", "User")
  Write-Host "  > Added $PmDir to user PATH"
}
$env:PATH = "$PmDir;$env:PATH"
Write-Host "  > Installed global command: pm" -ForegroundColor Green

Write-Host ""
Write-Host "=== Done! ===" -ForegroundColor Green
Write-Host "  Install dir : $InstallDir"
Write-Host "  Config      : $configPath"
Write-Host ""
Write-Host "  Commands (open a NEW terminal first):" -ForegroundColor Cyan
Write-Host "    pm status          -- sync status + event counts"
Write-Host "    pm messages        -- view typed messages"
Write-Host "    pm sync            -- push data to server now"
Write-Host "    pm service status  -- check if service is running"
Write-Host "    pm config          -- show config"
Write-Host "    pm help            -- all commands"
Write-Host ""
Write-Host "  Or run manually: cd `"$InstallDir`"; node src\index.js"
