#Requires -Version 7.2
# Run on a dedicated Windows worker, separate from project builds.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Code', 'Agent')][string] $Product,
    [Parameter(Mandatory)][ValidateSet('Payload', 'Installer')][string] $Stage,
    [Parameter(Mandatory)][string] $Directory,
    [Parameter(Mandatory)][string] $ApprovedManifest,
    [string] $Wix = "$HOME\.nuget\packages\wixtoolset.sdk\5.0.2\tools\net472\x64\wix.exe",
    [switch] $Manual,
    [switch] $Sign
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This tool requires Windows.' }
if ($Manual -and ($env:CI -or $env:GITHUB_ACTIONS -or $env:TF_BUILD)) {
    throw 'Manual signing is for an interactive release operator only.'
}

# Use fixed names instead of taking paths, tool locations or commands from a build.
$expected = if ($Stage -eq 'Installer') {
    if ($Product -eq 'Code') { 'GaiaCode-preview-x64.msi' } else { 'GaiaLocalAgent-preview-x64.msi' }
} elseif ($Product -eq 'Code') {
    'GaiaCode.exe', 'GaiaCode.dll', 'GaiaCode.Shared.dll', 'Gaia.Sdk.dll'
} else {
    'gaia-local-agent.exe', 'Gaia.Agent.Tray.exe'
}

$root = Get-Item -LiteralPath $Directory
if ($root -isnot [IO.DirectoryInfo] -or $root.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
    throw 'Use a dedicated staging directory.'
}
$manifest = Get-Content -Raw -LiteralPath $ApprovedManifest | ConvertFrom-Json -AsHashtable
if ($manifest -isnot [Collections.IDictionary] -or $manifest.Count -ne @($expected).Count) {
    throw 'Provide exactly the approved files for this release stage.'
}

# Check the entire batch before consuming quota. The helper checks the private
# signing copy against the same reviewed hash again, immediately before SignTool.
$batch = foreach ($name in $expected) {
    $digest = $manifest[$name]
    if ($digest -isnot [string] -or $digest -notmatch '\A[0-9a-f]{64}\z') {
        throw "Missing or invalid approved hash for $name."
    }
    $file = Get-Item -LiteralPath (Join-Path $root.FullName $name)
    if ($file -isnot [IO.FileInfo] -or $file.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) -or
        (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne $digest -or
        (Get-AuthenticodeSignature -LiteralPath $file.FullName).Status -ne 'NotSigned') {
        throw "Expected the approved unsigned file for $name."
    }
    [pscustomobject]@{ File = $file.FullName; SHA256 = $digest }
}

$options = @{
    Tenant = $env:AZURE_TENANT_ID
    Subscription = $env:AZURE_SUBSCRIPTION_ID
    ResourceGroup = $env:AZURE_SIGNING_RESOURCE_GROUP
    Account = $env:AZURE_SIGNING_ACCOUNT
    Profile = $env:AZURE_SIGNING_PROFILE
    Endpoint = $env:AZURE_SIGNING_ENDPOINT
    Publisher = $env:AZURE_SIGNING_PUBLISHER
    SignTool = $env:SIGNTOOL_PATH
    Dlib = $env:AZURE_SIGNING_DLIB
}
if (-not $Manual) { $options.ReleaseClientId = $env:AZURE_CLIENT_ID }
foreach ($key in $options.Keys) {
    if ([string]::IsNullOrWhiteSpace($options[$key])) { throw "Missing release configuration for $key." }
}

foreach ($item in $batch) {
    & "$PSScriptRoot/Invoke-ArtifactSigning.ps1" @options -File $item.File -ExpectedSha256 $item.SHA256 -Sign:$Sign
}
if ($Sign -and $Stage -eq 'Installer') {
    & "$PSScriptRoot/Test-SignedInstaller.ps1" -Package $batch.File -Product $Product -Publisher $options.Publisher -Wix $Wix
}
