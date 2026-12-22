# Run in a separate PowerShell 7 process.
param([Parameter(Mandatory)][ValidateSet('up','stop','status','schema','check')][string]$Action)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$endpoint = docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}'
if ($LASTEXITCODE -or $endpoint -ne 'npipe:////./pipe/dockerDesktopLinuxEngine') { throw 'Local Docker Desktop required' }
Get-ChildItem Env: | Where-Object Name -Match '^(SREZ_|COMPOSE_|POSTGRES_|DATABASE_URL$|DOCKER_HOST$|DOCKER_CONTEXT$)' |
    ForEach-Object { Remove-Item -LiteralPath "Env:$($_.Name)" }
$file = '.env.platform-admin'
if (!(Test-Path -LiteralPath $file)) {
    if ($Action -ne 'up') { throw 'Run up first' }
    $values = foreach ($key in 'POSTGRES_PASSWORD','SREZ_JWT_KEY','SREZ_CSRF_KEY','SREZ_WISHLIST_KEY','SREZ_S3_ACCESS_KEY','SREZ_S3_SECRET_KEY') {
        "$key=" + [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    }
    $values | Set-Content -LiteralPath $file -Encoding ascii
}
$lines = Get-Content -LiteralPath $file
if ($lines.Count -ne 6 -or ($lines -notmatch '^(POSTGRES_PASSWORD|SREZ_(JWT_KEY|CSRF_KEY|WISHLIST_KEY|S3_ACCESS_KEY|S3_SECRET_KEY))=[0-9A-F]{64}$')) { throw 'Invalid local fixture keys' }
$env:SREZ_FRONTEND_PORT='5185'
$env:SREZ_MEDIA_PORT='18485'
$dc = @('--context','desktop-linux','compose','-p','srez-platform-admin-qa','--env-file',$file,
    '-f','compose.integration.yaml','-f','compose.payments-sandbox.yaml','-f','compose.platform-admin.yaml')
switch ($Action) {
    up     {
        docker @dc up -d --build --wait --wait-timeout 240
        if ($LASTEXITCODE) { exit $LASTEXITCODE }
        Invoke-WebRequest 'http://127.0.0.1:5185/api/health' -MaximumRedirection 0 -TimeoutSec 10 |
            Select-Object StatusCode
    }
    stop   { docker @dc stop }
    status { docker @dc ps -a }
    schema { docker @dc exec -T db psql -X -U srez -d srez_payments_sandbox -v ON_ERROR_STOP=1 -c 'SELECT current_database(),count(*),max(version) FROM schema_migrations;' }
    check  { docker @dc config --quiet }
}
exit $LASTEXITCODE
