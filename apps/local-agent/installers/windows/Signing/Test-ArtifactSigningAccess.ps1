#Requires -Version 7.2
# Read-only check for the selected CLI principal. Never changes RBAC or sends a file.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][guid] $Tenant,
    [Parameter(Mandatory)][guid] $Subscription,
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9._-]+$')][string] $ResourceGroup,
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9-]+$')][string] $Account,
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9-]+$')][string] $Profile,
    [Parameter(Mandatory)][ValidatePattern('^https://[a-z0-9]+\.codesigning\.azure\.net/?$')][string] $Endpoint,
    [guid] $ReleaseClientId,
    [switch] $RequireReady
)

$ErrorActionPreference = 'Stop'
$subscriptionId = $Subscription.ToString()
$context = az account show --subscription $subscriptionId --only-show-errors --output json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $context.id -ne $subscriptionId -or $context.tenantId -ne $Tenant.ToString()) {
    throw 'Verify the Azure CLI identity, tenant and subscription.'
}

$automated = $PSBoundParameters.ContainsKey('ReleaseClientId')
if ($automated) {
    # The CLI-based signing library uses the active login. Never fall back to a
    # human account or another principal with access to the same subscription.
    $activeLogin = az account show --only-show-errors --output json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $ReleaseClientId -eq [guid]::Empty -or
        $activeLogin.id -ne $subscriptionId -or $activeLogin.tenantId -ne $Tenant.ToString() -or
        $activeLogin.user.type -ne 'servicePrincipal' -or $activeLogin.user.name -ne $ReleaseClientId.ToString() -or
        $context.user.type -ne $activeLogin.user.type -or $context.user.name -ne $activeLogin.user.name) {
        throw 'The active Azure CLI login must be the configured release identity.'
    }
}

function Get-ManagementResource([string] $Path, [string] $Version) {
    $url = "https://management.azure.com/subscriptions/$subscriptionId/resourceGroups/$ResourceGroup/providers/$Path" +
        "?api-version=$Version"
    $result = az rest --method get --subscription $subscriptionId --url $url --only-show-errors --output json |
        ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or -not $result) {
        throw 'Cannot read Azure signing metadata. Check the resource names and management read permissions.'
    }
    return $result
}

function Test-SignAction($Patterns) {
    foreach ($pattern in $Patterns) {
        if (-not $pattern) { continue }
        $regex = '^' + [regex]::Escape($pattern).Replace('\*', '.*') + '$'
        if ('Microsoft.CodeSigning/certificateProfiles/Sign/action' -match $regex) { return $true }
    }
    return $false
}

$accountPath = "Microsoft.CodeSigning/codeSigningAccounts/$Account"
$profilePath = "$accountPath/certificateProfiles/$Profile"
# Profile-scoped signers cannot read the parent account. For automation, the
# regional endpoint comes from protected release configuration checked at setup.
$endpointMatches = $null
if (-not $automated) {
    $service = (Get-ManagementResource $accountPath '2025-10-13').properties
    $endpointMatches = ([string]$service.accountUri).TrimEnd('/') -eq $Endpoint.TrimEnd('/')
}
$certificate = (Get-ManagementResource $profilePath '2025-10-13').properties
$permissions = Get-ManagementResource "$profilePath/providers/Microsoft.Authorization/permissions" '2022-04-01'

# Each permission block has its own exclusions. A management wildcard alone
# does not grant signing. Conditional or incomplete results need manual review.
$access = 'Missing'
foreach ($block in $permissions.value) {
    if ((Test-SignAction $block.dataActions) -and -not (Test-SignAction $block.notDataActions)) {
        if (-not $block.condition -and -not $block.conditionVersion) {
            $access = 'Granted'
            break
        }
        $access = 'Indeterminate'
    }
}
if ($permissions.nextLink -or $null -eq $permissions.value) { $access = 'Indeterminate' }

$active = $certificate.profileType -eq 'PublicTrust' -and $certificate.status -eq 'Active' -and
    $certificate.provisioningState -eq 'Succeeded'
$addressOmitted = $false.Equals($certificate.includeStreetAddress) -and $false.Equals($certificate.includePostalCode)
$passed = ($automated -or $endpointMatches) -and $active -and $addressOmitted -and $access -eq 'Granted'
[pscustomobject]@{
    ReleaseIdentityVerified = $automated
    EndpointSource = if ($automated) { 'Release configuration' } else { 'Azure account' }
    EndpointMatches = $endpointMatches
    PublicProfileActive = $active
    StreetAndPostalOmitted = $addressOmitted
    SigningPermission = $access
    PreflightPassed = $passed
}
if ($RequireReady -and -not $passed) {
    throw "Check the endpoint, active public profile, address exclusions and Certificate Profile Signer access ($access)."
}
