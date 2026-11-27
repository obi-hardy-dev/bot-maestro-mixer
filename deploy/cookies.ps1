<#
.SYNOPSIS
Sends freshly exported YouTube cookies to the server and checks that YouTube accepts them.

.DESCRIPTION
Uses the newest *cookies*.txt in your Downloads folder (or -Path), copies it to the
server, swaps it in for the bot (no restart needed), runs a test lookup, and deletes
the local copy once it works. The file's contents are never printed.

How to export cookies that last: deploy\README.md, step 2.

.EXAMPLE
.\deploy\cookies.ps1
.\deploy\cookies.ps1 -Path C:\somewhere\cookies.txt
#>
param(
    [string]$Path,
    [string]$Server,
    # Keep the local file after a successful upload (it's deleted by default)
    [switch]$Keep
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
$Server = Get-MaestroServer $Server

if (-not $Path) {
    $downloads = Join-Path $HOME 'Downloads'
    $newest = Get-ChildItem $downloads -Filter '*cookies*.txt' -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $newest) {
        throw "No *cookies*.txt in $downloads. Export them first (deploy\README.md, step 2) or pass -Path."
    }
    $Path = $newest.FullName
}
$file = Get-Item $Path
$age = (Get-Date) - $file.LastWriteTime
Write-Host "Using $($file.Name), exported $([int]$age.TotalMinutes) minutes ago"
if ($age.TotalHours -gt 2) {
    Write-Warning 'That file is more than 2 hours old; if the test fails, export a fresh one.'
}

# Sanity checks without showing anything from the file
$text = Get-Content $file.FullName -Raw
if ($text -notmatch 'HTTP Cookie File') {
    throw 'That does not look like a cookies.txt export (Netscape format).'
}
if ($text -notmatch 'youtube\.com') {
    throw 'That file has no youtube.com cookies.'
}
if ($text -notmatch 'LOGIN_INFO') {
    Write-Warning 'No YouTube sign-in cookie found; was the account signed in when you exported?'
}
Remove-Variable text

$staging = Join-Path ([IO.Path]::GetTempPath()) 'maestro-cookies'
New-Item -ItemType Directory -Force $staging | Out-Null
try {
    Copy-Item $file.FullName (Join-Path $staging 'cookies.txt.new')
    $script = (Get-Content (Join-Path $PSScriptRoot 'server-cookies.sh') -Raw) -replace "`r`n", "`n"
    [IO.File]::WriteAllText((Join-Path $staging 'maestro-cookies.sh'), $script)

    Write-Host "Copying to $Server..."
    Invoke-Checked 'Copying to the server' { scp -q (Join-Path $staging 'cookies.txt.new') (Join-Path $staging 'maestro-cookies.sh') "${Server}:~/" }

    Write-Host 'Installing and testing...'
    ssh $Server 'bash ~/maestro-cookies.sh; s=$?; rm -f ~/maestro-cookies.sh ~/cookies.txt.new; exit $s'
    if ($LASTEXITCODE -ne 0) {
        Write-Host 'YouTube rejected these cookies. Export fresh ones (new private window, robots.txt, close right away) and run this again.' -ForegroundColor Red
        exit 1
    }
} finally {
    Remove-Item -Recurse -Force $staging -ErrorAction SilentlyContinue
}

if (-not $Keep) {
    Remove-Item $file.FullName
    Write-Host "Deleted the local copy ($($file.Name))."
}
Write-Host 'Cookies updated; downloads work again.' -ForegroundColor Green
