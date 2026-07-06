# East Gate NVR — Register ngrok as a Windows Scheduled Task
# Run this ONCE as Administrator to set up auto-start on boot.
#
# Usage (from an elevated PowerShell prompt):
#   .\east-gate-nvr-register.ps1

#Requires -RunAsAdministrator

$TaskName   = "EastGateNVR-ngrok"
$ScriptPath = "$PSScriptRoot\east-gate-nvr-startup.ps1"
$LogonUser  = "SYSTEM"

if (-not (Test-Path $ScriptPath)) {
    Write-Error "Startup script not found at: $ScriptPath"
    exit 1
}

$action  = New-ScheduledTaskAction `
    -Execute "powershell.exe" `
    -Argument "-NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$ScriptPath`""

$trigger = New-ScheduledTaskTrigger -AtStartup

$settings = New-ScheduledTaskSettingsSet `
    -ExecutionTimeLimit (New-TimeSpan -Hours 0) `
    -RestartCount 99 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -StartWhenAvailable `
    -RunOnlyIfNetworkAvailable

$principal = New-ScheduledTaskPrincipal `
    -UserId $LogonUser `
    -LogonType ServiceAccount `
    -RunLevel Highest

$task = New-ScheduledTask `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Principal $principal `
    -Description "Keeps the ngrok tunnel alive so ResiSync can reach the East Gate NVR remotely."

Register-ScheduledTask -TaskName $TaskName -InputObject $task -Force

Write-Host ""
Write-Host "Task '$TaskName' registered successfully." -ForegroundColor Green
Write-Host "It will start automatically at next boot, or you can start it now:"
Write-Host "  Start-ScheduledTask -TaskName '$TaskName'" -ForegroundColor Cyan
Write-Host ""

$start = Read-Host "Start the tunnel now? (y/n)"
if ($start -eq "y") {
    Start-ScheduledTask -TaskName $TaskName
    Write-Host "Tunnel started." -ForegroundColor Green
}
