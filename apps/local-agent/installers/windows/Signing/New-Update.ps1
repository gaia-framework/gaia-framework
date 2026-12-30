# PowerShell 7. Keep the signing provider and all private keys outside the checkout.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Package,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][Security.Cryptography.ECDsa]$ReleaseKey,
    [Parameter(Mandatory)][string]$PublicKey,
    [Parameter(Mandatory)][version]$Version,
    [Parameter(Mandatory)][version]$MinimumVersion,
    [Parameter(Mandatory)][DateTimeOffset]$ExpiresAt
)
$ErrorActionPreference = 'Stop'
if ($ExpiresAt -le [DateTimeOffset]::UtcNow -or $MinimumVersion -gt $Version -or
    $ReleaseKey.ExportParameters($false).Curve.Oid.Value -ne '1.2.840.10045.3.1.7') {
    throw 'Check version policy, manifest expiration and the signing key type.'
}
foreach ($release in @($Version,$MinimumVersion)) {
    if ($release.Revision -ge 0 -or $release.Build -lt 0 -or $release.Build -gt 65535 -or
        $release.Minor -gt 255 -or $release.Major -gt 255) { throw 'Expected a three-part MSI version.' }
}
$expected = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $PublicKey).Path)
if ([Convert]::ToBase64String($expected) -cne [Convert]::ToBase64String($ReleaseKey.ExportSubjectPublicKeyInfo())) {
    throw 'Release key does not match the pinned public key.'
}
if (Test-Path -LiteralPath $OutputDirectory) { throw 'Choose a new output directory.' }
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$final = "$dir\agent.msi"
Copy-Item -LiteralPath $Package -Destination $final
$lock = [IO.File]::OpenRead($final)
try {
    if ((Get-AuthenticodeSignature -LiteralPath $final).Status -ne 'Valid') { throw 'Expected a trusted, signed MSI.' }
    if ($lock.Length -le 0 -or $lock.Length -gt 512MB) { throw 'Installer is outside the allowed size range.' }
    $metadata = [ordered]@{
        schema = 1
        product = 'gaia-local-agent'
        channel = 'preview'
        os = 'windows'
        arch = 'x64'
        protocolMin = 1
        protocolMax = 1
        version = $Version.ToString(3)
        minimumVersion = $MinimumVersion.ToString(3)
        size = $lock.Length
        sha256 = (Get-FileHash -InputStream $lock -Algorithm SHA256).Hash.ToLowerInvariant()
        expiresAt = $ExpiresAt.UtcDateTime.ToString('O')
    }
    $body = [Text.Encoding]::UTF8.GetBytes(($metadata | ConvertTo-Json -Compress))
    $signature = $ReleaseKey.SignData($body,[Security.Cryptography.HashAlgorithmName]::SHA256,
        [Security.Cryptography.DSASignatureFormat]::Rfc3279DerSequence)
    [IO.File]::WriteAllBytes("$dir\manifest.sig", $signature)
    [IO.File]::WriteAllBytes("$dir\manifest.json", $body)
} finally { $lock.Dispose() }
