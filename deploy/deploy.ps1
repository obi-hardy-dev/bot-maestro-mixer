<#
.SYNOPSIS
Deploys the committed code of Maestro and maestro-web to the server, rebuilds and restarts.

.DESCRIPTION
Bundles the branch from both repos, copies the bundles up over SSH, and runs
server-update.sh there. Only committed code is deployed; nothing goes through GitHub.

The settings go up too: Maestro\prod.env becomes the server's bot.env and
maestro-web\prod.env its web.env, after checking them. Your local files are the
source of truth, so edits made directly on the server are replaced. -SkipEnv
leaves the server's settings alone.

.EXAMPLE
.\deploy\deploy.ps1 -Server root@1.2.3.4     # the first time (the server is remembered)
.\deploy\deploy.ps1                          # after that
.\deploy\deploy.ps1 -Only bot                # rebuild just the bot
.\deploy\deploy.ps1 -Branch feature/x        # try a branch other than master
#>
param(
    [string]$Server,
    [string]$Branch = 'master',
    [ValidateSet('all', 'bot', 'web')][string]$Only = 'all',
    # Don't upload the prod.env files
    [switch]$SkipEnv
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
$Server = Get-MaestroServer $Server

$envFiles = @()
if (-not $SkipEnv) {
    $botEnv = Join-Path $PSScriptRoot '..\prod.env'
    $webEnv = Join-Path $PSScriptRoot '..\..\maestro-web\prod.env'
    foreach ($file in $botEnv, $webEnv) {
        if (-not (Test-Path $file)) { throw "Missing $file (or run with -SkipEnv to keep the server's settings)." }
    }
    $problems = Test-ProdEnv (Read-EnvFile $botEnv) (Read-EnvFile $webEnv)
    if ($problems) {
        $problems | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
        throw 'Fix the prod.env problems above (nothing was deployed).'
    }
    if (-not (Read-EnvFile $webEnv)['CONTACT']) {
        Write-Warning 'web prod.env has no CONTACT; the Terms & Privacy page will show no contact.'
    }
    $envFiles = @(@{ Source = $botEnv; Name = 'maestro-bot.env' }, @{ Source = $webEnv; Name = 'maestro-web.env' })
}

$repos = @()
if ($Only -ne 'web') { $repos += @{ Name = 'Maestro'; Dir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path; Bundle = 'maestro.bundle' } }
if ($Only -ne 'bot') { $repos += @{ Name = 'maestro-web'; Dir = (Resolve-Path (Join-Path $PSScriptRoot '..\..\maestro-web')).Path; Bundle = 'maestro-web.bundle' } }

$staging = Join-Path ([IO.Path]::GetTempPath()) 'maestro-deploy'
New-Item -ItemType Directory -Force $staging | Out-Null

try {
    foreach ($repo in $repos) {
        Push-Location $repo.Dir
        try {
            Invoke-Checked "Finding $Branch in $($repo.Name)" { git rev-parse --verify --quiet "refs/heads/$Branch" | Out-Null }
            if (git status --porcelain --untracked-files=no) {
                Write-Warning "$($repo.Name) has uncommitted changes; only committed code is deployed."
            }
            Write-Host "$($repo.Name): $(git log --oneline -1 $Branch)"
            Invoke-Checked "Bundling $($repo.Name)" { git bundle create -q (Join-Path $staging $repo.Bundle) $Branch }
        } finally {
            Pop-Location
        }
    }

    # Unix line endings, whatever git's checkout settings did to the script
    $script = (Get-Content (Join-Path $PSScriptRoot 'server-update.sh') -Raw) -replace "`r`n", "`n"
    [IO.File]::WriteAllText((Join-Path $staging 'maestro-update.sh'), $script)

    # Unix line endings here too, or values would end in a stray carriage return
    foreach ($envFile in $envFiles) {
        $content = (Get-Content $envFile.Source -Raw) -replace "`r`n", "`n"
        [IO.File]::WriteAllText((Join-Path $staging $envFile.Name), $content)
    }

    $files = @($repos | ForEach-Object { Join-Path $staging $_.Bundle }) +
        @($envFiles | ForEach-Object { Join-Path $staging $_.Name }) +
        (Join-Path $staging 'maestro-update.sh')
    Write-Host "Copying to $Server..."
    Invoke-Checked 'Copying to the server' { scp -q @files "${Server}:~/" }

    Write-Host 'Updating the server (the first build of a change can take several minutes)...'
    Invoke-Checked 'The server update' { ssh $Server "bash ~/maestro-update.sh '$Branch' $Only && rm -f ~/maestro-update.sh" }
    Write-Host 'Deployed.' -ForegroundColor Green
} finally {
    Remove-Item -Recurse -Force $staging -ErrorAction SilentlyContinue
}
