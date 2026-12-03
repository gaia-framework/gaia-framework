param(
  [string]$LanAddress,
  [string]$BrowserWebsocketUrl,
  [ValidateRange(1, 65535)]
  [int]$BackendPort = 3001,
  [ValidateSet("Seaweed", "Azure")]
  [string]$StagingProvider = "Seaweed",
  [switch]$BridgeMode,
  [switch]$WindowsHostUdp,
  [string]$OutputDirectory
)

$ErrorActionPreference = "Stop"
if ($BridgeMode -and $WindowsHostUdp) { throw "BridgeMode and WindowsHostUdp are mutually exclusive." }
$root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$out = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else { Join-Path $root "out\realtime-media" }
$outputEnvFile = Join-Path $out ".env"
$config = Join-Path $out "config"
$certs = Join-Path $out "certs"
New-Item -ItemType Directory -Force -Path $config, $certs | Out-Null

if (-not $LanAddress) {
  $defaultRoute = Get-NetRoute -AddressFamily IPv4 -DestinationPrefix "0.0.0.0/0" |
    Where-Object { $_.NextHop -ne "0.0.0.0" } |
    Sort-Object RouteMetric, InterfaceMetric |
    Select-Object -First 1
  if ($defaultRoute) {
    $LanAddress = Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $defaultRoute.InterfaceIndex |
      Where-Object { $_.IPAddress -notlike "169.254.*" } |
      Select-Object -First 1 -ExpandProperty IPAddress
  }
}
if (-not $LanAddress) { throw "A LAN IPv4 address is required." }
if (-not $BrowserWebsocketUrl) { $BrowserWebsocketUrl = "ws://${LanAddress}:7880" }
$viewerUri = $null
if (-not [Uri]::TryCreate($BrowserWebsocketUrl, [UriKind]::Absolute, [ref]$viewerUri) -or $viewerUri.Scheme -notin @("ws", "wss")) {
  throw "BrowserWebsocketUrl must be an absolute ws:// or wss:// URL."
}
if ($viewerUri.AbsolutePath.TrimEnd('/') -match '/rtc(?:/v1)?$') {
  throw "BrowserWebsocketUrl must be the LiveKit base URL without /rtc or /rtc/v1; the browser SDK appends that path."
}
function New-Secret([int]$Bytes = 32) {
  $buffer = New-Object byte[] $Bytes
  $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $generator.GetBytes($buffer) } finally { $generator.Dispose() }
  return ([BitConverter]::ToString($buffer) -replace "-", "").ToLowerInvariant()
}

$apiKey = "gaia-local-$(New-Secret 8)"
$apiSecret = New-Secret 32
$caCert = Join-Path $certs "ca.crt"
$mixedWindowsTopology = $BridgeMode -or $WindowsHostUdp
$serviceHost = if ($mixedWindowsTopology) { "livekit" } else { "127.0.0.1" }
$redisHost = if ($mixedWindowsTopology) { "realtime-media-redis" } else { "127.0.0.1" }
$ingressServiceHost = if ($BridgeMode) { "livekit" } else { "127.0.0.1" }
$ingressRedisHost = if ($BridgeMode) { "realtime-media-redis" } else { "127.0.0.1" }
$backendServiceHost = if ($mixedWindowsTopology) { $LanAddress } else { "127.0.0.1" }
$containerCallbackHost = if ($mixedWindowsTopology) { "host.docker.internal" } else { "127.0.0.1" }
$ingressRtcConfig = if ($BridgeMode) {
@"
rtc_config:
  force_tcp: true
  tcp_port: 7885
"@
} else {
@"
rtc_config:
  udp_port: 7885
"@
}
$liveKitRtcTransportConfig = if ($BridgeMode) {
@"
  force_tcp: true
"@
} else {
  ""
}

if ($StagingProvider -eq "Seaweed") {
  $opensslCommand = Get-Command openssl -ErrorAction SilentlyContinue
  $openssl = if ($opensslCommand) { $opensslCommand.Source } else { $null }
  if (-not $openssl) {
    $gitOpenSsl = Join-Path $env:ProgramFiles "Git\usr\bin\openssl.exe"
    if (Test-Path -LiteralPath $gitOpenSsl) { $openssl = $gitOpenSsl }
  }
  if (-not $openssl) { throw "OpenSSL is required to generate local TLS staging certificates." }

@"
[req]
distinguished_name=dn
x509_extensions=v3_ca
prompt=no
[dn]
CN=GAIA Realtime Media Local CA
[v3_ca]
basicConstraints=critical,CA:TRUE
keyUsage=critical,keyCertSign,cRLSign
subjectKeyIdentifier=hash
"@ | Set-Content -Encoding ascii (Join-Path $certs "ca.cnf")
  $savedErrorActionPreference = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  & $openssl req -x509 -newkey rsa:3072 -nodes -days 30 -config (Join-Path $certs "ca.cnf") -keyout (Join-Path $certs "ca.key") -out (Join-Path $certs "ca.crt") 2>$null
  if ($LASTEXITCODE -ne 0) { throw "OpenSSL failed while generating the local CA." }
@"
[req]
distinguished_name=dn
req_extensions=san
prompt=no
[dn]
CN=localhost
[san]
subjectAltName=DNS:localhost,DNS:host.docker.internal,IP:127.0.0.1,IP:$LanAddress
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
"@ | Set-Content -Encoding ascii (Join-Path $certs "server.cnf")
  & $openssl req -new -newkey rsa:3072 -nodes -config (Join-Path $certs "server.cnf") -keyout (Join-Path $certs "private.key") -out (Join-Path $certs "server.csr") 2>$null
  if ($LASTEXITCODE -ne 0) { throw "OpenSSL failed while generating the local server key." }
  & $openssl x509 -req -days 30 -in (Join-Path $certs "server.csr") -CA (Join-Path $certs "ca.crt") -CAkey (Join-Path $certs "ca.key") -CAcreateserial -extensions san -extfile (Join-Path $certs "server.cnf") -out (Join-Path $certs "public.crt") 2>$null
  if ($LASTEXITCODE -ne 0) { throw "OpenSSL failed while signing the local server certificate." }
  $ErrorActionPreference = $savedErrorActionPreference
}

@"
port: 7880
log_level: info
redis:
  address: ${redisHost}:6390
rtc:
  node_ip: $LanAddress
  tcp_port: 7881
  udp_port: 7882
  use_external_ip: false
$liveKitRtcTransportConfig
keys:
  ${apiKey}: $apiSecret
ingress:
  whip_base_url: http://${LanAddress}:8080/whip
turn:
  enabled: true
  udp_port: 3478
  relay_range_start: 30000
  relay_range_end: 30010
"@ | Set-Content -Encoding utf8 (Join-Path $config "livekit.yaml")
@"
log_level: info
api_key: $apiKey
api_secret: $apiSecret
ws_url: ws://${ingressServiceHost}:7880
redis:
  address: ${ingressRedisHost}:6390
health_port: 8082
whip_proxy_enabled: true
$ingressRtcConfig
cpu_cost:
  rtmp_cpu_cost: 2
  whip_cpu_cost: 2
  whip_bypass_transcoding_cpu_cost: 0.1
  url_cpu_cost: 2
"@ | Set-Content -Encoding utf8 (Join-Path $config "ingress.yaml")
@"
log_level: info
api_key: $apiKey
api_secret: $apiSecret
ws_url: ws://${serviceHost}:7880
insecure: true
redis:
  address: ${redisHost}:6390
health_port: 8081
"@ | Set-Content -Encoding utf8 (Join-Path $config "egress.yaml")

$stagingBucket = "gaia-realtime-media"
if ($StagingProvider -eq "Seaweed") {
  $stagingAccessKey = "gaia$(New-Secret 8)"
  $stagingSecretKey = New-Secret 32
  $seaweedIdentity = @{
    identities = @(
      @{
        name = "gaia-realtime-media-staging"
        credentials = @(@{ accessKey = $stagingAccessKey; secretKey = $stagingSecretKey })
        actions = @("Read", "Write", "List")
      }
    )
  }
  $seaweedIdentity | ConvertTo-Json -Depth 5 | Set-Content -Encoding ascii (Join-Path $config "seaweed-s3.json")
  $stagingProviderValue = "s3"
  $stagingEndpoint = "https://${backendServiceHost}:8333"
  $stagingRegion = "us-east-1"
  $stagingForcePathStyle = "true"
  $stagingAccountName = ""
  $stagingAccountKey = ""
  $stagingTlsCaPath = $caCert -replace '\\','/'
  $containerCaPath = "/etc/livekit/certs/ca.crt"
  $egressContainerCaPath = "/etc/livekit-certs/ca.crt"
} else {
  $stagingAccountName = $env:REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_NAME
  $stagingAccountKey = $env:REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_KEY
  if (-not $stagingAccountName -or -not $stagingAccountKey) {
    throw "Azure staging requires REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_NAME and REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_KEY in the environment."
  }
  $stagingProviderValue = "azure"
  $stagingEndpoint = ""
  $stagingRegion = "us-east-1"
  $stagingAccessKey = ""
  $stagingSecretKey = ""
  $stagingForcePathStyle = "false"
  $stagingTlsCaPath = ""
  $containerCaPath = ""
  $egressContainerCaPath = ""
}

@"
REALTIME_MEDIA_ENABLED=true
REALTIME_MEDIA_API_URL=http://${backendServiceHost}:7880
REALTIME_MEDIA_WEBSOCKET_URL=$BrowserWebsocketUrl
REALTIME_MEDIA_WEBHOOK_PUBLIC_URL=http://${containerCallbackHost}:$BackendPort/api/v1/realtime-media/livekit/webhook
REALTIME_MEDIA_API_KEY=$apiKey
REALTIME_MEDIA_API_SECRET=$apiSecret
REALTIME_MEDIA_TEMP_STORAGE_PROVIDER=$stagingProviderValue
REALTIME_MEDIA_TEMP_STORAGE_BUCKET=$stagingBucket
REALTIME_MEDIA_TEMP_STORAGE_ENDPOINT=$stagingEndpoint
REALTIME_MEDIA_TEMP_STORAGE_REGION=$stagingRegion
REALTIME_MEDIA_TEMP_STORAGE_ACCESS_KEY=$stagingAccessKey
REALTIME_MEDIA_TEMP_STORAGE_SECRET_KEY=$stagingSecretKey
REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_NAME=$stagingAccountName
REALTIME_MEDIA_TEMP_STORAGE_ACCOUNT_KEY=$stagingAccountKey
REALTIME_MEDIA_TEMP_STORAGE_FORCE_PATH_STYLE=$stagingForcePathStyle
REALTIME_MEDIA_TEMP_STORAGE_TLS_CA_PATH=$stagingTlsCaPath
REALTIME_MEDIA_VISION_ENABLED=true
REALTIME_MEDIA_CONFIG_DIR=$($config -replace '\\','/')
REALTIME_MEDIA_CERTS_DIR=$($certs -replace '\\','/')
REALTIME_MEDIA_CA_CONTAINER_PATH=$containerCaPath
REALTIME_MEDIA_EGRESS_CA_CONTAINER_PATH=$egressContainerCaPath
"@ | Set-Content -Encoding ascii (Join-Path $out ".env")

$runningOnWindows = $env:OS -eq "Windows_NT"
if (-not $runningOnWindows) {
  & chmod 700 $out $config $certs
  & chmod 600 (Join-Path $out ".env")
  if ($StagingProvider -eq "Seaweed") {
    & chmod 600 (Join-Path $certs "ca.key") (Join-Path $certs "private.key") (Join-Path $config "seaweed-s3.json")
  }
}

Write-Host "Prepared GAIA realtime media profile for LAN address $LanAddress."
Write-Host "Browser signaling URL: $BrowserWebsocketUrl"
$storageServices = if ($StagingProvider -eq "Seaweed") { "realtime-media-seaweedfs " } else { "" }
if ($BridgeMode) {
  Write-Host "Prepared the Windows bridge-mode topology with SFU ICE/TCP for the publisher leg."
  Write-Host "This avoids Docker Desktop's UDP port-forwarding path but does not replace the direct-UDP host-network gate."
  Write-Host "Start with: docker compose --env-file `"$outputEnvFile`" -f docker-compose.yml -f scripts/realtime-media/docker-compose.bridge.yml --profile realtime-media up -d realtime-media-redis ${storageServices}livekit livekit-ingress livekit-egress"
} elseif ($WindowsHostUdp) {
  Write-Host "Prepared the Windows mixed topology with host-networked Ingress and bridge-networked LiveKit."
  Write-Host "Ingress proxies WHIP signaling to the SFU; explicit SFU UDP/TCP ports support Pi, browser, and native viewers."
  Write-Host "Start with: docker compose --env-file `"$outputEnvFile`" -f docker-compose.yml -f scripts/realtime-media/docker-compose.windows-host-udp.yml --profile realtime-media up -d realtime-media-redis ${storageServices}livekit livekit-ingress livekit-egress"
} else {
  Write-Host "Direct SFU UDP requires Docker Desktop host networking, Apply and restart, and successful Windows/LAN reachability checks."
  Write-Host "If that preflight fails, rerun this script with -BridgeMode and use the ICE/TCP fallback."
  Write-Host "Start with: docker compose --env-file `"$outputEnvFile`" --profile realtime-media up -d realtime-media-redis ${storageServices}livekit livekit-ingress livekit-egress"
}
