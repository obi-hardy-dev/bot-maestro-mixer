<#
.SYNOPSIS
Signs the server's browser in to the throwaway YouTube account, so it can keep the bot's cookies fresh.

.DESCRIPTION
The server has no screen, so this opens an SSH tunnel and starts the browser service in
sign-in mode; its window shows up in your own browser at http://localhost:6080.
Sign in, check YouTube shows the account, then close that window (X, top right).
The server then exports the cookies, and this script checks YouTube accepts them.

Needed once, and again only if Google signs the browser out (the bot DMs you).

.EXAMPLE
.\deploy\browser-signin.ps1
#>
param(
    [string]$Server,
    # Local port for the tunnel, if 6080 is taken on your PC
    [int]$LocalPort = 6080
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
$Server = Get-MaestroServer $Server

$url = "http://localhost:$LocalPort/vnc.html?autoconnect=1&resize=remote"
Write-Host "Starting the browser on $Server (the first run builds it, which takes a few minutes)..."
Write-Host "It opens here when ready: $url" -ForegroundColor Cyan

# Opens the page once the tunnel answers
$opener = Start-Job -ArgumentList $LocalPort, $url {
    param($port, $url)
    for ($i = 0; $i -lt 600; $i++) {
        Start-Sleep 2
        try {
            $response = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "http://localhost:$port/vnc.html"
            if ($response.StatusCode -eq 200) {
                Start-Process $url
                return
            }
        } catch { }
    }
}

try {
    ssh -t -L "${LocalPort}:localhost:6080" $Server 'cd ~/maestro/Maestro/deploy && docker compose run --rm -p 127.0.0.1:6080:6080 browser signin'
    $signedIn = $LASTEXITCODE -eq 0
} finally {
    Stop-Job $opener -ErrorAction SilentlyContinue
    Remove-Job $opener -Force -ErrorAction SilentlyContinue
}
if (-not $signedIn) {
    Write-Host 'No signed-in session was exported. Run this again and make sure YouTube shows the account before closing the window.' -ForegroundColor Red
    exit 1
}

Write-Host 'Checking that YouTube accepts the new cookies...'
# A video that has been up since 2005; --simulate checks access without downloading.
# No double quotes: Windows PowerShell mangles them when passing arguments to ssh.
$test = 'd=$(mktemp -d) && cp /browser-cookies/cookies.txt $d/c.txt && node_modules/youtube-dl-exec/bin/yt-dlp --cookies $d/c.txt --simulate -f bestaudio https://www.youtube.com/watch?v=jNQXAC9IVRw; s=$?; rm -rf $d; exit $s'
$output = ssh $Server "cd ~/maestro/Maestro/deploy && docker compose exec -T bot sh -c '$test'" 2>&1 | Out-String
if ($LASTEXITCODE -ne 0 -or $output -match 'no longer valid|confirm you.re not a bot') {
    $output -split "`n" | Where-Object { $_ -match 'ERROR|WARNING' } | Select-Object -First 5 | Write-Host
    Write-Host 'YouTube rejected the exported cookies. Try signing in again; if it keeps failing, see deploy\README.md ("Automatic cookies").' -ForegroundColor Red
    exit 1
}
Write-Host 'Signed in; the server now refreshes the cookies by itself every 6 hours.' -ForegroundColor Green
