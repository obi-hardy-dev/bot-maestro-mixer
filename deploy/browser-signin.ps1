<#
.SYNOPSIS
Signs the server's browser in to the throwaway YouTube account, so it can keep the bot's cookies fresh.

.DESCRIPTION
The browser's window shows up in your own browser at http://localhost:6080. Sign in, check
YouTube shows the account, then close that window (X, top right). The cookies are then
exported on the server, and this script checks YouTube accepts them.

By default the browser runs on the server, through an SSH tunnel. Google often asks for
a phone number when you sign in from a server; -Local avoids that: the same browser runs
in Docker Desktop on your PC (your home connection), and the signed-in profile is then
copied to the server.

Needed once, and again only if Google signs the browser out (the bot DMs you).

.EXAMPLE
.\deploy\browser-signin.ps1
.\deploy\browser-signin.ps1 -Local     # sign in on this PC (needs Docker Desktop running)
.\deploy\browser-signin.ps1 -Local -SkipSignIn   # retry the upload without signing in again
#>
param(
    [string]$Server,
    # Sign in with Docker on this PC, then copy the profile to the server
    [switch]$Local,
    # With -Local: upload the sign-in already on this PC instead of signing in again
    [switch]$SkipSignIn,
    # Local port for the browser page, if 6080 is taken on your PC
    [int]$LocalPort = 6080
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
$Server = Get-MaestroServer $Server

$url = "http://localhost:$LocalPort/vnc.html?autoconnect=1&resize=remote"

# Opens the browser page on this PC once it answers. Returns the job; stop it afterwards.
function Start-PageOpener {
    Start-Job -ArgumentList $LocalPort, $url {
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
}

function Stop-PageOpener($Job) {
    Stop-Job $Job -ErrorAction SilentlyContinue
    Remove-Job $Job -Force -ErrorAction SilentlyContinue
}

# Runs a native command with all its output discarded and returns its exit code.
# (In Windows PowerShell, redirecting a native command's errors would otherwise throw.)
function Invoke-Quiet([scriptblock]$Command) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $Command *> $null
        return $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
}

function Write-SignInFailed {
    Write-Host 'No signed-in session was exported. Run this again and make sure YouTube shows the account before closing the window.' -ForegroundColor Red
}

if ($Local) {
    if ((Invoke-Quiet { docker info }) -ne 0) {
        throw 'Docker is not running. Start Docker Desktop and run this again.'
    }
    $image = 'maestro-browser-signin'
    # The signed-in profile on this PC; deleted once the server has it
    $volume = 'maestro-browser-signin'
    $staging = Join-Path ([IO.Path]::GetTempPath()) 'maestro-browser-profile'
    $retry = 'Your sign-in on this PC is kept: retry the upload with  .\deploy\browser-signin.ps1 -Local -SkipSignIn'

    Write-Host 'Building the browser (the first time takes a few minutes)...'
    Invoke-Checked 'Building the browser' { docker build -q -t $image (Join-Path $PSScriptRoot 'browser') | Out-Null }

    if ($SkipSignIn) {
        if ((Invoke-Quiet { docker volume inspect $volume }) -ne 0) {
            throw 'There is no sign-in on this PC to upload. Run without -SkipSignIn.'
        }
        Write-Host 'Using the sign-in already on this PC.'
    } else {
        # Start from a fresh profile
        Invoke-Quiet { docker volume rm -f $volume } | Out-Null
        Write-Host "It opens here when ready: $url" -ForegroundColor Cyan
        $opener = Start-PageOpener
        try {
            docker run --rm -it -p "127.0.0.1:${LocalPort}:6080" -v "${volume}:/profile" $image signin
            $signedIn = $LASTEXITCODE -eq 0
        } finally {
            Stop-PageOpener $opener
        }
        if (-not $signedIn) {
            Write-SignInFailed
            exit 1
        }
    }

    try {
        # Pack only the profile proper (Default, where the sign-in lives) and Local State,
        # without caches; Chromium downloads its other components again by itself
        Remove-Item -Recurse -Force $staging -ErrorAction SilentlyContinue
        New-Item -ItemType Directory -Force $staging | Out-Null
        Invoke-Checked 'Packing the profile' {
            docker run --rm -v "${volume}:/profile:ro" -v "${staging}:/out" --entrypoint tar $image `
                czf /out/profile.tgz -C /profile --wildcards-match-slash --ignore-case `
                --exclude=*cache* --exclude=*/Service?Worker `
                Default 'Local State'
        }
        $size = [math]::Round((Get-Item (Join-Path $staging 'profile.tgz')).Length / 1MB, 1)
        Write-Host "Copying the signed-in profile ($size MB) to $Server..."
        Invoke-Checked 'Copying to the server' { scp -q (Join-Path $staging 'profile.tgz') "${Server}:~/maestro-profile.tgz" }

        Write-Host 'Installing it and opening YouTube from the server...'
        ssh $Server 'cd ~/maestro/Maestro/deploy && docker compose run --rm -v $HOME/maestro-profile.tgz:/import/profile.tgz:ro browser import; s=$?; rm -f ~/maestro-profile.tgz; exit $s'
        if ($LASTEXITCODE -ne 0) {
            Write-Host 'The server could not use the profile (see the [browser] lines above). If it says NOT SIGNED IN, Google ended the session when it moved to the server.' -ForegroundColor Red
            Write-Host $retry -ForegroundColor Yellow
            exit 1
        }
        # The server has it now
        Invoke-Quiet { docker volume rm -f $volume } | Out-Null
    } catch {
        Write-Host $retry -ForegroundColor Yellow
        throw
    } finally {
        Remove-Item -Recurse -Force $staging -ErrorAction SilentlyContinue
    }
} else {
    Write-Host "Starting the browser on $Server (the first run builds it, which takes a few minutes)..."
    Write-Host "It opens here when ready: $url" -ForegroundColor Cyan
    $opener = Start-PageOpener
    try {
        ssh -t -L "${LocalPort}:localhost:6080" $Server 'cd ~/maestro/Maestro/deploy && docker compose run --rm -p 127.0.0.1:6080:6080 browser signin'
        $signedIn = $LASTEXITCODE -eq 0
    } finally {
        Stop-PageOpener $opener
    }
    if (-not $signedIn) {
        Write-SignInFailed
        exit 1
    }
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
