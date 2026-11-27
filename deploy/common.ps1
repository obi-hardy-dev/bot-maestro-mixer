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

# Reads KEY=value lines from an env file into a hashtable (comments and blanks skipped).
function Read-EnvFile([string]$Path) {
    $values = @{}
    foreach ($line in Get-Content $Path) {
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$') {
            $values[$Matches[1]] = $Matches[2].Trim().Trim('"').Trim("'")
        }
    }
    return $values
}

# Checks the two prod.env files before they go to the server. Never prints values.
# Returns a list of problems; empty means they're fine.
function Test-ProdEnv([hashtable]$Bot, [hashtable]$Web) {
    $problems = @()
    foreach ($key in 'DISCORD_TOKEN', 'DISCORD_CLIENT_ID', 'BOT_API_SECRET') {
        if (-not $Bot[$key]) { $problems += "bot prod.env: $key is missing" }
    }
    foreach ($key in 'DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'NEXTAUTH_SECRET', 'BOT_API_SECRET') {
        if (-not $Web[$key]) { $problems += "web prod.env: $key is missing" }
    }
    if ($Bot['BOT_API_SECRET'] -and $Web['BOT_API_SECRET'] -and $Bot['BOT_API_SECRET'] -cne $Web['BOT_API_SECRET']) {
        $problems += 'BOT_API_SECRET differs between the two files (the dashboard could not reach the bot)'
    }
    if ($Bot['DISCORD_CLIENT_ID'] -and $Web['DISCORD_CLIENT_ID'] -and $Bot['DISCORD_CLIENT_ID'] -ne $Web['DISCORD_CLIENT_ID']) {
        $problems += 'DISCORD_CLIENT_ID differs between the two files'
    }
    if ($Bot['OWNER_ID'] -and $Bot['OWNER_ID'] -notmatch '^\d{17,20}$') {
        $problems += 'bot prod.env: OWNER_ID must be your Discord user ID (a long number), not a username'
    }
    if ($Web['OWNER_ID'] -and -not $Bot['OWNER_ID']) {
        $problems += 'OWNER_ID is in the web prod.env, but only the bot reads it; move it to the bot prod.env'
    }
    return $problems
}

# Runs a native command and stops the script if it fails.
function Invoke-Checked([string]$What, [scriptblock]$Command) {
    & $Command
    if ($LASTEXITCODE -ne 0) {
        throw "$What failed (exit code $LASTEXITCODE)"
    }
}
