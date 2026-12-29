#Requires -Version 7.2
# Inspect an already signed preview without invoking Windows Installer or signing again.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $Package,
    [Parameter(Mandatory)][ValidateSet('Code', 'Agent')][string] $Product,
    [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string] $Publisher,
    [string] $Wix = "$HOME\.nuget\packages\wixtoolset.sdk\5.0.2\tools\net472\x64\wix.exe"
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This check requires Windows.' }

function Test-InstallerFile([string] $Path, [string] $Name) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    $leaf = $signature.SignerCertificate
    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode' -or
        -not $signature.TimeStamperCertificate -or -not $leaf -or
        $leaf.GetNameInfo('SimpleName', $false) -cne $Publisher) {
        throw "Invalid signature, timestamp or publisher for $Name."
    }
    & "$PSScriptRoot\Test-PublisherSubject.ps1" -Subject $leaf.SubjectName
    [pscustomobject]@{
        File = $Name
        Publisher = $Publisher
        SHA256 = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
    }
}

$msi = Get-Item -LiteralPath $Package
if ($msi -isnot [IO.FileInfo] -or $msi.Extension -ne '.msi') { throw 'Expected a signed MSI.' }
$required = if ($Product -eq 'Code') {
    'GaiaCode.exe', 'GaiaCode.dll', 'GaiaCode.Shared.dll', 'Gaia.Sdk.dll'
} else {
    'Gaia.Agent.Tray.exe', 'gaia-local-agent.exe'
}
$lab = [IO.Directory]::CreateTempSubdirectory('gaia-signature-').FullName
try {
    # Inspect the same private copy throughout. Validate the container before extraction.
    $copy = Join-Path $lab 'package.msi'
    [IO.File]::Copy($msi.FullName, $copy)
    $receipt = @(Test-InstallerFile $copy $msi.Name)
    & $Wix msi decompile $copy -x "$lab\payload" -o "$lab\package.wxs" | Out-Host
    if ($LASTEXITCODE) { throw 'Cannot extract the signed installer.' }
    [xml] $xml = Get-Content -LiteralPath "$lab\package.wxs" -Raw
    $entries = $xml.SelectNodes("//*[local-name()='File']")
    foreach ($name in $required) {
        $matchesByName = @($entries | Where-Object { $_.GetAttribute('Name') -eq $name })
        if ($matchesByName.Count -ne 1) { throw "Missing or duplicate payload entry for $name." }
        $entry = $matchesByName[0]
        $id = $entry.GetAttribute('Id')
        if ($id -notmatch '^[a-z][a-z0-9_.]+$' -or $entry.ParentNode.ParentNode.Id -ne 'INSTALLFOLDER') {
            throw "Unexpected payload location for $name."
        }
        $file = Join-Path $lab $name
        [IO.File]::Copy("$lab\payload\File\$id", $file)
        $receipt += Test-InstallerFile $file $name
    }
    $receipt
} finally {
    if ((Resolve-Path -LiteralPath $lab).Path -eq $lab -and [IO.Path]::GetFileName($lab).StartsWith('gaia-signature-')) {
        Remove-Item -LiteralPath $lab -Recurse -Force
    }
}
