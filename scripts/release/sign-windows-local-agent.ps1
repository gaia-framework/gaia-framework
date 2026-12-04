[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string] $Executable
)

$ErrorActionPreference = 'Stop'
$file = Get-Item -LiteralPath $Executable
if ($file -isnot [IO.FileInfo] -or $file.Extension -ne '.exe') {
    throw 'Expected a Windows executable to sign.'
}
if ([string]::IsNullOrWhiteSpace($env:WINDOWS_CODESIGN_CERT_BASE64) -or
    [string]::IsNullOrWhiteSpace($env:WINDOWS_CODESIGN_CERT_PASSWORD)) {
    throw 'Windows release signing requires WINDOWS_CODESIGN_CERT_BASE64 and WINDOWS_CODESIGN_CERT_PASSWORD.'
}

$kitsRoot = Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots' -Name KitsRoot10
$signTool = Get-ChildItem -Path (Join-Path $kitsRoot 'bin\10.*\x64\signtool.exe') -File |
    Sort-Object { [version] $_.Directory.Parent.Name } -Descending |
    Select-Object -First 1
if (-not $signTool) {
    throw 'Install the Windows SDK signing tools for x64.'
}

$temp = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [IO.Path]::GetTempPath() }
$pfxPath = Join-Path $temp ("gaia-signing-{0}.pfx" -f [guid]::NewGuid())
try {
    [IO.File]::WriteAllBytes($pfxPath, [Convert]::FromBase64String($env:WINDOWS_CODESIGN_CERT_BASE64))
    $password = ConvertTo-SecureString -String $env:WINDOWS_CODESIGN_CERT_PASSWORD -AsPlainText -Force
    $pfx = Get-PfxData -FilePath $pfxPath -Password $password

    & $signTool.FullName sign /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 /f $pfxPath /p $env:WINDOWS_CODESIGN_CERT_PASSWORD $file.FullName
    if ($LASTEXITCODE -ne 0) {
        throw "SignTool signing failed with exit code $LASTEXITCODE."
    }

    & $signTool.FullName verify /pa /all /tw $file.FullName
    if ($LASTEXITCODE -ne 0) {
        throw "SignTool verification failed with exit code $LASTEXITCODE."
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode' -or
        -not $signature.TimeStamperCertificate -or
        $pfx.EndEntityCertificates.Thumbprint -notcontains $signature.SignerCertificate.Thumbprint) {
        throw 'Expected a valid, timestamped Authenticode signature from the configured signing certificate.'
    }
    Write-Output "Verified Windows release signature from $($signature.SignerCertificate.Subject)."
} finally {
    if (Test-Path -LiteralPath $pfxPath) {
        Remove-Item -LiteralPath $pfxPath -Force
    }
}
