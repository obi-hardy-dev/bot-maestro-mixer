<#
.SYNOPSIS
Lets Maestro reach YouTube through this PC's internet connection, so it needs no cookies.

.DESCRIPTION
YouTube asks server IPs to "confirm you're not a bot", but not home connections. This
keeps an SSH connection from this PC to the server that opens a SOCKS proxy there
(ssh -R); the bot sends yt-dlp through it whenever it's up and falls back to cookies
when it's not (PC off). Only yt-dlp uses it: Discord voice stays direct.

-Install (default) does everything once:
  1. Makes an SSH key just for the tunnel (~\.ssh\maestro_tunnel, no passphrase).
  2. Sets up a "maestro-tunnel" login on the server that may only open this proxy.
  3. Adds a scheduled task that keeps the tunnel up while you're logged in,
     reconnecting by itself, with no window.

Uses about 60-70 MB of upload per hour of new audio; cached tracks cost nothing.

.EXAMPLE
.\deploy\home-tunnel.ps1             # install (or repair) and start
.\deploy\home-tunnel.ps1 -Status     # is it running, and does the server see it?
.\deploy\home-tunnel.ps1 -Uninstall  # stop it and remove the task
#>
param(
    [string]$Server,
    [switch]$Status,
    [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
$Server = Get-MaestroServer $Server
$serverHost = ($Server -split '@')[-1]

$taskName = 'Maestro home tunnel'
$key = Join-Path $HOME '.ssh\maestro_tunnel'
$runnerDir = Join-Path $env:LOCALAPPDATA 'Maestro'
$runner = Join-Path $runnerDir 'home-tunnel-run.ps1'
$listen = '172.17.0.1:1080'

# Whether the server has the proxy port open (asked as root, with your usual key)
function Test-ServerListener {
    try {
        $out = ssh -o BatchMode=yes $Server "ss -Hltn 'sport = :1080' | grep -c 172.17.0.1" 2>$null
        return ([int]($out | Select-Object -First 1) -gt 0)
    } catch {
        return $false
    }
}

function Show-Status {
    $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if ($task) {
        Write-Host "Scheduled task: $($task.State)"
    } else {
        Write-Host 'Scheduled task: not installed'
    }
    if (Test-ServerListener) {
        Write-Host 'Server: the tunnel is up; YouTube downloads go through this PC.' -ForegroundColor Green
    } else {
        Write-Host 'Server: no tunnel; the bot uses cookies.' -ForegroundColor Yellow
    }
}

if ($Status) {
    Show-Status
    exit 0
}

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    Get-CimInstance Win32_Process -Filter "Name = 'ssh.exe'" |
        Where-Object { $_.CommandLine -like '*maestro_tunnel*' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Remove-Item -Recurse -Force $runnerDir -ErrorAction SilentlyContinue
    Write-Host 'Tunnel stopped and removed. The bot falls back to cookies.'
    Write-Host "(The key $key and the server's maestro-tunnel login are kept; delete them by hand if you like.)"
    exit 0
}

# 1. A key just for the tunnel. No passphrase: it runs unattended, and the server
#    only lets it open the proxy.
if (-not (Test-Path $key)) {
    Write-Host 'Making a key for the tunnel...'
    # '""' passes an empty passphrase (Windows PowerShell drops a plain '')
    Invoke-Checked 'Making the key' { ssh-keygen -q -t ed25519 -N '""' -C 'maestro-tunnel' -f $key }
}

# 2. The restricted login on the server
Write-Host "Setting up the tunnel login on $Server..."
$staging = Join-Path ([IO.Path]::GetTempPath()) 'maestro-tunnel'
New-Item -ItemType Directory -Force $staging | Out-Null
try {
    $script = (Get-Content (Join-Path $PSScriptRoot 'server-tunnel.sh') -Raw) -replace "`r`n", "`n"
    [IO.File]::WriteAllText((Join-Path $staging 'maestro-tunnel-setup.sh'), $script)
    Copy-Item "$key.pub" (Join-Path $staging 'maestro-tunnel.pub')
    Invoke-Checked 'Copying to the server' { scp -q (Join-Path $staging 'maestro-tunnel-setup.sh') (Join-Path $staging 'maestro-tunnel.pub') "${Server}:~/" }
    Invoke-Checked 'Setting up the server' { ssh $Server 'bash ~/maestro-tunnel-setup.sh; s=$?; rm -f ~/maestro-tunnel-setup.sh ~/maestro-tunnel.pub; exit $s' }
} finally {
    Remove-Item -Recurse -Force $staging -ErrorAction SilentlyContinue
}

# 3. The runner, kept outside the repo so the task doesn't depend on this folder
New-Item -ItemType Directory -Force $runnerDir | Out-Null
$runnerScript = @"
# Keeps Maestro's home tunnel up; started by the "$taskName" scheduled task.
# Written by deploy\home-tunnel.ps1; run that again to change it.
while (`$true) {
    ssh -N -i '$key' ``
        -o BatchMode=yes -o ExitOnForwardFailure=yes ``
        -o ServerAliveInterval=30 -o ServerAliveCountMax=3 ``
        -o StrictHostKeyChecking=accept-new ``
        -R $listen maestro-tunnel@$serverHost
    # Dropped (sleep, network change, server restart): try again shortly
    Start-Sleep -Seconds 15
}
"@
[IO.File]::WriteAllText($runner, $runnerScript)

Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name = 'ssh.exe'" |
    Where-Object { $_.CommandLine -like '*maestro_tunnel*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$runner`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings `
    -Description "Lets the Maestro bot reach YouTube through this PC's connection (deploy\home-tunnel.ps1)." | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Host "Installed the '$taskName' task (starts when you log in) and started it."

Write-Host 'Waiting for the server to see the tunnel...'
for ($i = 0; $i -lt 15; $i++) {
    Start-Sleep -Seconds 2
    if (Test-ServerListener) { break }
}
Show-Status
