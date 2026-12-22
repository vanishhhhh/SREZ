# PowerShell 7. Run with pwsh -File in a separate process.
param(
    [Parameter(Mandatory)][ValidateSet('up','check','clean','stop','status','login')][string]$Action,
    [ValidatePattern('^qa02_(owner_[abc]|admin|finance|buyer_(0[1-9]|10))$')][string]$Login,
    [switch]$Provider,
    [string]$ShopFile = ".env.payments-sandbox"
)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
Get-ChildItem Env: | Where-Object Name -Match '^(SREZ_|COMPOSE_|POSTGRES_|DATABASE_URL$|DOCKER_HOST$|DOCKER_CONTEXT$)' |
    ForEach-Object { Remove-Item -LiteralPath "Env:$($_.Name)" }
$pipe = docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}'
if ($LASTEXITCODE -or $pipe -ne 'npipe:////./pipe/dockerDesktopLinuxEngine') { throw 'Local Docker Desktop required' }
$env:DOCKER_CONTEXT = 'desktop-linux'
$project = 'srez-platform-market-qa'
$file = '.env.platform-market'
if ($Provider) {
    if ($Action -notin 'up','login','stop','status') { throw 'Provider profile supports only up, login, stop, status' }
    $project='srez-platform-provider-qa'
    $file='.env.platform-provider'
}
$keys = 'POSTGRES_PASSWORD','SREZ_JWT_KEY','SREZ_CSRF_KEY','SREZ_WISHLIST_KEY','SREZ_S3_ACCESS_KEY','SREZ_S3_SECRET_KEY','QA02_LOGIN_SEED'
if (!(Test-Path -LiteralPath $file)) {
    if ($Action -ne 'up') { throw 'Run up first' }
    $values = foreach ($key in $keys) {
        "$key=" + [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    }
    $values | Set-Content -LiteralPath $file -Encoding ascii
}
$lines = Get-Content -LiteralPath $file
if ($lines.Count -ne $keys.Count) { throw 'Unexpected configuration' }
for ($i=0; $i -lt $keys.Count; $i++) {
    if ($lines[$i] -cnotmatch ('^'+$keys[$i]+'=[A-F0-9]{64}$')) { throw 'Invalid fixture key' }
}
$seed = $lines[-1].Split('=')[1]
if ($Action -eq 'login') {
    if (!$Login) { throw 'Specify -Login qa02_owner_a (or another fixture login)' }
    $bytes = [Security.Cryptography.HMACSHA256]::HashData([Convert]::FromHexString($seed),[Text.Encoding]::ASCII.GetBytes($Login.ToLowerInvariant()))
    Set-Clipboard -Value ([Convert]::ToHexString($bytes))
    Write-Output 'Local password copied to clipboard. Clear it after use.'
    exit 0
}
$env:SREZ_MEDIA_PORT='18486'
$dc = @('compose','-p',$project,'--env-file',$file,'-f','compose.qa.yaml',
        '-f','compose.payments-sandbox.yaml','-f','compose.platform-market.yaml')
if ($Provider) {
    $env:SREZ_MEDIA_PORT='18487'
    $dc=@('compose','-p',$project,'--env-file',$file,'-f','compose.qa.yaml')
    if ($Action -eq 'up') {
        # Import only the two test values. Verify shop identity over HTTPS before starting anything.
        $config=Get-Content -LiteralPath $ShopFile
        $shop=($config -cmatch '^SREZ_YOOKASSA_SHOP_ID=') -replace '^.*?=',''
        $key=($config -cmatch '^SREZ_YOOKASSA_SECRET_KEY=') -replace '^.*?=',''
        if ($shop.Count -ne 1 -or $key.Count -ne 1 -or $shop[0] -cnotmatch '^\d{1,24}$' -or $key[0] -cnotmatch '^test_[A-Za-z0-9_-]{16,}$') {
            throw 'Test shop credentials required'
        }
        Remove-Item Env:QA_PROVIDER_IP -ErrorAction SilentlyContinue
        foreach ($ip in ([Net.Dns]::GetHostAddresses('api.yookassa.ru') | Where-Object AddressFamily -eq InterNetwork)) {
            $address=$ip.IPAddressToString
            $response=('user = "'+$shop[0]+':'+$key[0]+'"') | curl.exe -q --config - -fs --connect-timeout 5 --max-time 12 --resolve "api.yookassa.ru:443:$address" https://api.yookassa.ru/v3/me
            if ($LASTEXITCODE) { continue }
            $me=$response | ConvertFrom-Json
            if ($me.test -isnot [bool] -or !$me.test -or $me.account_id -cne $shop[0] -or $me.status -ne 'enabled') { throw 'Not an enabled test shop' }
            $env:QA_PROVIDER_IP=$address
            break
        }
        if (!$env:QA_PROVIDER_IP) { throw 'Test shop unavailable' }
        $env:SREZ_YOOKASSA_SHOP_ID=$shop[0]
        $env:SREZ_YOOKASSA_SECRET_KEY=$key[0]
        $dc+=@('-f','compose.payments-sandbox.yaml','-f','compose.platform-provider.yaml')
    }
}
function Invoke-MarketCompose {
    docker @dc @args
    if ($LASTEXITCODE) { throw 'Fixture Compose command failed' }
}
if ($Action -eq 'status') { Invoke-MarketCompose ps -a; exit 0 }
if ($Action -eq 'stop') { Invoke-MarketCompose stop; exit 0 }
$env:GOOS='linux'
$env:GOARCH='amd64'
$env:CGO_ENABLED='0'
go build -tags=marketqa -o tmp/market02 ./scripts/market02
if ($LASTEXITCODE) { throw 'Fixture build failed' }
# Background jobs compete with the fixture manifest's exclusive locks during upgrades.
if ($Action -in 'up','clean') { Invoke-MarketCompose stop frontend app }
if ($Action -ne 'check') { Invoke-MarketCompose up -d --wait db }
$id = docker @dc ps -q db
if ($LASTEXITCODE -or !$id) { throw 'No running fixture database' }
$binding = docker inspect --format '{{.Name}} {{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{end}}' $id
if ($LASTEXITCODE -or $binding -ne "/$project-db-1 ${project}_default") { throw 'Wrong fixture container' }
$private = docker network inspect "${project}_default" --format '{{.Internal}}'
if ($LASTEXITCODE -or $private -ne 'true') { throw 'Private network required' }
docker cp tmp/market02 "${id}:/tmp/market02"
if ($LASTEXITCODE) { throw 'Cannot stage QA binary' }
docker exec $id chmod 755 /tmp/market02
if ($LASTEXITCODE) { throw 'Cannot prepare QA binary' }
$mode=if ($Provider) {'provider'} else {$Action}
$seed | docker exec -i -u postgres $id /tmp/market02 $mode
if ($LASTEXITCODE) { throw 'Fixture validation failed' }
if ($Action -eq 'up') {
    Invoke-MarketCompose up -d --build --wait --wait-timeout 180
    $port=if ($Provider) {5187} else {5186}
    Invoke-WebRequest "http://127.0.0.1:$port/api/health" -MaximumRedirection 0 -TimeoutSec 10 | Select-Object StatusCode
}
if ($Action -eq 'clean') { Invoke-MarketCompose stop }
if ($Action -eq 'check') {
    node scripts/market02/api.mjs
    if ($LASTEXITCODE) { throw 'Fixture API checks failed' }
}
