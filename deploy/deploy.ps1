<#
.SYNOPSIS
Deploys the committed code of Maestro and maestro-web to the server, rebuilds and restarts.

.DESCRIPTION
Bundles the branch from both repos, copies the bundles up over SSH, and runs
server-update.sh there. Only committed code is deployed; nothing goes through GitHub.

.EXAMPLE
.\deploy\deploy.ps1 -Server root@1.2.3.4     # the first time (the server is remembered)
.\deploy\deploy.ps1                          # after that
.\deploy\deploy.ps1 -Only bot                # rebuild just the bot
.\deploy\deploy.ps1 -Branch master
#>
param(
    [string]$Server,
    [string]$Branch = 'feature/deploy-prep',
    [ValidateSet('all', 'bot', 'web')][string]$Only = 'all'
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
$Server = Get-MaestroServer $Server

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

    $files = @($repos | ForEach-Object { Join-Path $staging $_.Bundle }) + (Join-Path $staging 'maestro-update.sh')
    Write-Host "Copying to $Server..."
    Invoke-Checked 'Copying to the server' { scp -q @files "${Server}:~/" }

    Write-Host 'Updating the server (the first build of a change can take several minutes)...'
    Invoke-Checked 'The server update' { ssh $Server "bash ~/maestro-update.sh '$Branch' $Only && rm -f ~/maestro-update.sh" }
    Write-Host 'Deployed.' -ForegroundColor Green
} finally {
    Remove-Item -Recurse -Force $staging -ErrorAction SilentlyContinue
}
