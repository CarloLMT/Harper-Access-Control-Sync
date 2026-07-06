# East Gate NVR — ngrok Auto-Tunnel
# Keeps the ngrok tunnel alive so ResiSync can reach the UniFi NVR remotely.
#
# SETUP (run once as Administrator):
#   1. Install ngrok: https://ngrok.com/download  (or: winget install ngrok)
#   2. Authenticate ngrok: ngrok config add-authtoken <your-authtoken>
#   3. Register this script to run at startup:
#        Register-ScheduledTask -Xml (Get-Content "$PSScriptRoot\east-gate-nvr-task.xml" -Raw) -TaskName "EastGateNVR-ngrok" -Force
#      OR run the companion -register.ps1 script below.
#
# WHAT IT DOES:
#   Tunnels https://localhost:12445 → eastgatereplit.ngrok.app
#   Restarts ngrok automatically if it exits for any reason.

param(
    [string]$NgrokPath = "ngrok",           # full path to ngrok.exe if not in PATH
    [int]$RestartDelaySeconds = 5           # wait before restarting after a crash
)

$TunnelUrl  = "eastgatereplit.ngrok.app"
$LocalTarget = "https://localhost:12445"
$LogFile    = "$PSScriptRoot\east-gate-nvr-ngrok.log"

function Write-Log {
    param([string]$Message)
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $line = "$ts  $Message"
    Write-Host $line
    Add-Content -Path $LogFile -Value $line -Encoding UTF8
}

Write-Log "=== East Gate NVR ngrok tunnel starting ==="
Write-Log "  Local target : $LocalTarget"
Write-Log "  Public URL   : https://$TunnelUrl"

while ($true) {
    Write-Log "Starting ngrok process..."

    $proc = Start-Process `
        -FilePath $NgrokPath `
        -ArgumentList "http", "--url=$TunnelUrl", $LocalTarget, "--log=stdout" `
        -NoNewWindow `
        -PassThru `
        -RedirectStandardOutput "$PSScriptRoot\east-gate-nvr-ngrok-stdout.log" `
        -RedirectStandardError  "$PSScriptRoot\east-gate-nvr-ngrok-stderr.log"

    Write-Log "ngrok PID: $($proc.Id)"
    $proc.WaitForExit()

    $code = $proc.ExitCode
    Write-Log "ngrok exited (code $code). Restarting in $RestartDelaySeconds seconds..."
    Start-Sleep -Seconds $RestartDelaySeconds
}
