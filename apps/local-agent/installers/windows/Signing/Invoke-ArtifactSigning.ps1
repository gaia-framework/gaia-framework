#Requires -Version 7.2
# Run on Windows from an approved release workspace. No signing by default.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $File,
    [Parameter(Mandatory)][string] $SignTool,
    [Parameter(Mandatory)][string] $Dlib,
    [Parameter(Mandatory)][guid] $Tenant,
    [Parameter(Mandatory)][guid] $Subscription,
    [Parameter(Mandatory)][ValidatePattern('^https://[a-z0-9]+\.codesigning\.azure\.net/?$')][string] $Endpoint,
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9-]+$')][string] $Account,
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9-]+$')][string] $Profile,
    [Parameter(Mandatory)][string] $Publisher,
    [ValidatePattern('^[a-z0-9._-]+$')][string] $ResourceGroup,
    [guid] $ReleaseClientId,
    [ValidatePattern('^[A-Fa-f0-9]{64}$')][string] $ExpectedSha256,
    [switch] $Sign
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This tool requires Windows.' }
$automated = $PSBoundParameters.ContainsKey('ReleaseClientId')
if ($automated -and (-not $ResourceGroup -or -not $ExpectedSha256)) {
    throw 'Automated signing requires a resource group and the approved SHA-256.'
}
$artifact = Get-Item -LiteralPath $File
$tool = Get-Item -LiteralPath $SignTool
$library = Get-Item -LiteralPath $Dlib
if ($artifact.Extension -notin '.exe', '.msi', '.dll' -or $artifact.Length -le 0) {
    throw 'Choose one unpacked, first-party EXE, DLL or MSI.'
}
foreach ($inputFile in $artifact, $tool, $library) {
    if ($inputFile -isnot [IO.FileInfo] -or $inputFile.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
        throw 'Expected a regular file.'
    }
}
function Assert-ReviewedFile([string] $Path) {
    if ($ExpectedSha256 -and (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $ExpectedSha256) {
        throw 'The input does not match the approved SHA-256.'
    }
}

Assert-ReviewedFile $artifact.FullName
if ($tool.Name -ne 'signtool.exe' -or $library.Name -ne 'Azure.CodeSigning.Dlib.dll') {
    throw 'Use the Microsoft SignTool and matching Microsoft signing client.'
}
foreach ($binary in $tool, $library) {
    $auth = Get-AuthenticodeSignature -LiteralPath $binary.FullName
    if ($auth.Status -ne 'Valid' -or $auth.SignerCertificate.Subject -notmatch '(^|, )O=Microsoft Corporation(,|$)') {
        throw "Unverified Microsoft tool: $($binary.Name)"
    }
}
if ((Get-AuthenticodeSignature -LiteralPath $artifact.FullName).Status -ne 'NotSigned') {
    throw 'Expected an unsigned release artifact. Do not overwrite existing signatures.'
}
# The signing DLL uses the CLI default. A dry run can inspect another
# subscription without changing the operator's default.
$selection = @()
if (-not $Sign) { $selection = @('--subscription', $Subscription.ToString()) }
$context = az account show @selection --only-show-errors --output json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $context.tenantId -ne $Tenant.ToString() -or $context.id -ne $Subscription.ToString()) {
    throw 'Select the approved signing tenant and subscription in Azure CLI first.'
}
if ($ResourceGroup) {
    $access = @{
        Tenant = $Tenant
        Subscription = $Subscription
        ResourceGroup = $ResourceGroup
        Account = $Account
        Profile = $Profile
        Endpoint = $Endpoint
    }
    if ($automated) { $access.ReleaseClientId = $ReleaseClientId }
    $null = & "$PSScriptRoot/Test-ArtifactSigningAccess.ps1" @access -RequireReady
}
$settings = @{
    Endpoint = $Endpoint.TrimEnd('/')
    CodeSigningAccountName = $Account
    CertificateProfileName = $Profile
    ExcludeCredentials = @(
        'EnvironmentCredential', 'ManagedIdentityCredential', 'WorkloadIdentityCredential',
        'SharedTokenCacheCredential', 'VisualStudioCredential', 'VisualStudioCodeCredential',
        'AzurePowerShellCredential', 'AzureDeveloperCliCredential', 'InteractiveBrowserCredential'
    )
}
if (-not $Sign) {
    if ($ResourceGroup) {
        Write-Output "File and signing access checks passed for $($artifact.Name). No signature requested."
    } else {
        Write-Output "Local preflight passed for $($artifact.Name). Profile access and signing remain untested."
    }
    return
}
$metadata = [IO.Path]::GetTempFileName()
$copy = Join-Path $artifact.DirectoryName ([guid]::NewGuid().ToString() + $artifact.Extension)
try {
    $settings | ConvertTo-Json | Set-Content -LiteralPath $metadata -Encoding utf8NoBOM
    [IO.File]::Copy($artifact.FullName, $copy)
    Assert-ReviewedFile $copy
    & $tool.FullName sign /fd SHA256 /tr http://timestamp.acs.microsoft.com /td SHA256 /dlib $library.FullName /dmdf $metadata $copy
    if ($LASTEXITCODE -ne 0) { throw 'Artifact Signing failed.' }
    $signature = Get-AuthenticodeSignature -LiteralPath $copy
    & "$PSScriptRoot/Test-PublisherSubject.ps1" -Subject $signature.SignerCertificate.SubjectName
    & $tool.FullName verify /pa /all $copy
    if ($LASTEXITCODE -ne 0) { throw 'WinTrust verification failed.' }
    if ($signature.Status -ne 'Valid' -or -not $signature.TimeStamperCertificate -or
        $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -cne $Publisher) {
        throw 'Unexpected publisher, missing timestamp or invalid signature.'
    }
    Assert-ReviewedFile $artifact.FullName
    [IO.File]::Move($copy, $artifact.FullName, $true)
    Get-FileHash -LiteralPath $artifact.FullName -Algorithm SHA256
} finally {
    Remove-Item -LiteralPath $metadata -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $copy -ErrorAction SilentlyContinue
}
