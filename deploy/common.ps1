# Shared by deploy.ps1 and cookies.ps1.

$ServerFile = Join-Path $PSScriptRoot 'server.local'

# The SSH target (e.g. root@1.2.3.4). Given once with -Server, then remembered in deploy\server.local.
function Get-MaestroServer([string]$Server) {
    if ($Server) {
        Set-Content -Path $ServerFile -Value $Server -Encoding ascii
        return $Server
    }
    if (Test-Path $ServerFile) {
        return (Get-Content $ServerFile -TotalCount 1).Trim()
    }
    throw 'No server set yet. Run once with -Server root@YOUR_SERVER_IP (it is remembered in deploy\server.local).'
}

# Runs a native command and stops the script if it fails.
function Invoke-Checked([string]$What, [scriptblock]$Command) {
    & $Command
    if ($LASTEXITCODE -ne 0) {
        throw "$What failed (exit code $LASTEXITCODE)"
    }
}
