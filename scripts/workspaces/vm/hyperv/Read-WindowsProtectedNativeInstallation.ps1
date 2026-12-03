#Requires -Version 7.5
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$CopyDirectory,
    [Parameter(Mandatory)][string]$ApprovalDirectory,
    [Parameter(Mandatory)][string]$OsCopyIdentity,
    [Parameter(Mandatory)][long]$OsCopyBytes,
    [Parameter(Mandatory)][string]$DataCopyIdentity,
    [Parameter(Mandatory)][long]$DataCopyBytes,
    [Parameter(Mandatory)][string[]]$ExcludedOriginalFileIdentity,
    [Parameter(Mandatory)][string]$ManifestSha256,
    [Parameter(Mandatory)][string]$DiskHelperSha256,
    [Parameter(Mandatory)][string]$TransportHelperSha256,
    [Parameter(Mandatory)][string]$DockerExeSha256,
    [Parameter(Mandatory)][string]$DockerImageId
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not $IsWindows -or -not [Environment]::Is64BitProcess -or ('GaiaProtectedVhdxExt4' -as [type])) {
    throw 'Use an original fresh 64-bit Windows PowerShell 7.5 process.'
}
foreach ($digest in @($ManifestSha256, $DiskHelperSha256, $TransportHelperSha256, $DockerExeSha256)) {
    if ($digest -cnotmatch '\A[0-9a-f]{64}\z') { throw 'Independently approved lowercase SHA-256 pins required.' }
}

function Read-PinnedInspectionSource([string]$Name, [string]$Expected, $Held) {
    $path = [IO.Path]::Join($PSScriptRoot, $Name)
    for ($part = $path; $part; $part = [IO.Path]::GetDirectoryName($part)) {
        if (([IO.File]::GetAttributes($part) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'A reparse path in inspected source was refused.'
        }
    }
    $file = [IO.File]::Open($path, 'Open', 'Read', 'Read')
    $Held.Add($file)
    if ($file.Length -lt 1 -or $file.Length -gt 1048576) { throw 'Expected one bounded source file.' }
    $raw = [byte[]]::new([int]$file.Length)
    $file.ReadExactly($raw)
    if ($file.ReadByte() -ne -1 -or [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($raw)).ToLowerInvariant() -cne $Expected) {
        throw 'Exact approved inspection source differs.'
    }
    return [Text.UTF8Encoding]::new($false, $true).GetString($raw)
}

$heldSources = [Collections.Generic.List[IO.FileStream]]::new()
try {
    $diskHelper = Read-PinnedInspectionSource 'GaiaProtectedVhdxExt4.cs' $DiskHelperSha256 $heldSources
    $transportHelper = Read-PinnedInspectionSource 'GaiaProtectedVhdxDockerBind.cs' $TransportHelperSha256 $heldSources
    $imports = @'
using System.Diagnostics;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
'@
    Add-Type -TypeDefinition ($imports + "`n" + $diskHelper + "`n" + $transportHelper)
    $inspection = [GaiaProtectedVhdxExt4]::InspectDockerFileBinds(
        $CopyDirectory, $ApprovalDirectory, $OsCopyIdentity, $OsCopyBytes, $DataCopyIdentity, $DataCopyBytes,
        $ExcludedOriginalFileIdentity, $ManifestSha256, $DockerExeSha256, $DockerImageId)
}
finally {
    foreach ($source in $heldSources) { $source.Dispose() }
}
$disposition = [ordered]@{
    version = 1
    purpose = 'gaia-local-protected-inspection-client-exit-v1'
    containerName = $inspection.ContainerName
    originalClientExitCode = $inspection.OriginalClientExitCode
    diagnostic = $inspection.Diagnostic
}
[Console]::Error.WriteLine(($disposition | ConvertTo-Json -Compress))
if ($null -eq $inspection.InventoryJson) {
    exit 78
}
Write-Output $inspection.InventoryJson
