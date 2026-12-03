[CmdletBinding()]
param(
  [string]$OutputDirectory = "out/mqtt-acceptance/tls",
  [string[]]$DnsNames = @("localhost", "host.docker.internal"),
  [string[]]$IpAddresses = @("127.0.0.1"),
  [int]$ValidDays = 30
)

$ErrorActionPreference = "Stop"
$repositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$outputPath = [System.IO.Path]::GetFullPath((Join-Path $repositoryRoot $OutputDirectory))

$opensslCommand = Get-Command openssl -ErrorAction SilentlyContinue
$opensslPath = if ($null -ne $opensslCommand) { $opensslCommand.Source } else { $null }
if (-not $opensslPath) {
  $gitOpenSsl = "C:\Program Files\Git\usr\bin\openssl.exe"
  if (Test-Path -LiteralPath $gitOpenSsl) {
    $opensslPath = $gitOpenSsl
  }
}
if (-not $opensslPath) {
  throw "OpenSSL is required. Install it or use the OpenSSL bundled with Git for Windows."
}

New-Item -ItemType Directory -Force -Path $outputPath | Out-Null
$sanEntries = @()
$sanIndex = 1
foreach ($name in $DnsNames) {
  if ($name -notmatch '^[A-Za-z0-9.-]+$') { throw "Invalid DNS SAN: $name" }
  $sanEntries += "DNS.$sanIndex = $name"
  $sanIndex += 1
}
$ipIndex = 1
foreach ($address in $IpAddresses) {
  $parsedAddress = $null
  if (-not [System.Net.IPAddress]::TryParse($address, [ref]$parsedAddress)) {
    throw "Invalid IP SAN: $address"
  }
  $sanEntries += "IP.$ipIndex = $address"
  $ipIndex += 1
}
if ($sanEntries.Count -eq 0) { throw "At least one DNS or IP SAN is required." }

$extensionPath = Join-Path $outputPath "server.ext"
@"
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = @alt_names

[alt_names]
$($sanEntries -join "`n")
"@ | Set-Content -LiteralPath $extensionPath -Encoding ascii

& $opensslPath genrsa -out (Join-Path $outputPath "ca.key") 4096
& $opensslPath req -x509 -new -sha256 -key (Join-Path $outputPath "ca.key") -days $ValidDays -subj "/CN=GAIA MQTT Local Acceptance CA" -out (Join-Path $outputPath "ca.crt")
& $opensslPath genrsa -out (Join-Path $outputPath "server.key") 2048
& $opensslPath req -new -sha256 -key (Join-Path $outputPath "server.key") -subj "/CN=localhost" -out (Join-Path $outputPath "server.csr")
& $opensslPath x509 -req -sha256 -in (Join-Path $outputPath "server.csr") -CA (Join-Path $outputPath "ca.crt") -CAkey (Join-Path $outputPath "ca.key") -CAcreateserial -days $ValidDays -extfile $extensionPath -out (Join-Path $outputPath "server.crt")

Remove-Item -LiteralPath (Join-Path $outputPath "server.csr"), (Join-Path $outputPath "ca.srl"), $extensionPath -ErrorAction SilentlyContinue
Write-Output "Generated local MQTT acceptance certificates in $outputPath"
