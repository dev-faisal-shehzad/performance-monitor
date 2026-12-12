# Removes the guardian-agent Scheduled Task. Run as the same user, no admin.
#   powershell -ExecutionPolicy Bypass -File deploy\windows\uninstall.ps1
$ErrorActionPreference = "SilentlyContinue"
$TaskName = "GuardianAgent"
Stop-ScheduledTask -TaskName $TaskName
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
Write-Host "Removed scheduled task '$TaskName'."
