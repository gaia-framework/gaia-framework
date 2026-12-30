#Requires -Version 7.2
# Exercise the release preflight without a CLI, signing credentials or Azure access.
$ErrorActionPreference = 'Stop'
$probe = Join-Path $PSScriptRoot '../../Signing/Test-ArtifactSigningAccess.ps1'
$options = @{
    Tenant = [guid]::NewGuid()
    Subscription = [guid]::NewGuid()
    Endpoint = 'https://eus.codesigning.azure.net/'
    ResourceGroup = 'example-group'
    Account = 'example-account'
    Profile = 'example-profile'
}
$fixtureUser = @{ type = 'user'; name = 'manual@example.invalid' }
$fixtureTenant = $options.Tenant
$expectedUrl = 'https://management.azure.com/subscriptions/' + $options.Subscription +
    '/resourceGroups/example-group/providers/Microsoft.CodeSigning/codeSigningAccounts/example-account'
$fixtureEndpoint = $options.Endpoint
$certificate = @{
    profileType = 'PublicTrust'
    status = 'Active'
    provisioningState = 'Succeeded'
    includeStreetAddress = $false
    includePostalCode = $false
}
$sign = 'Microsoft.CodeSigning/certificateProfiles/Sign/action'
$permissions = @{ value = @(@{ dataActions = @($sign) }) }

function az {
    $global:LASTEXITCODE = 0
    if ($args[0] -eq 'account' -and $args[1] -eq 'show') {
        return @{ id = $options.Subscription; tenantId = $fixtureTenant; user = $fixtureUser } | ConvertTo-Json
    }
    if ($args -notcontains '--subscription' -or $args -notcontains $options.Subscription.ToString()) {
        throw 'The requested subscription must be explicit.'
    }
    if ($args[0] -ne 'rest' -or $args[1] -ne '--method' -or $args[2] -ne 'get' -or $args[5] -ne '--url') {
        throw 'Only read requests are allowed.'
    }
    $path = $args[6]
    $profileUrl = "$expectedUrl/certificateProfiles/example-profile"
    if ($path -eq ($expectedUrl + '?api-version=2025-10-13')) {
        if ($options.ReleaseClientId) { throw 'Profile signer attempted to read parent account.' }
        return @{ properties = @{ accountUri = $fixtureEndpoint } } | ConvertTo-Json
    }
    if ($path -eq ($profileUrl + '?api-version=2025-10-13')) {
        return @{ properties = $certificate } | ConvertTo-Json
    }
    if ($path -eq "$profileUrl/providers/Microsoft.Authorization/permissions?api-version=2022-04-01") {
        return $permissions | ConvertTo-Json -Depth 6
    }
    throw 'Unexpected Azure resource.'
}

function Assert-Preflight([string] $Access, [bool] $Passed) {
    $result = & $probe @options
    if ($result.SigningPermission -ne $Access -or $result.PreflightPassed -ne $Passed) {
        throw "Expected $Access, passed=$Passed. Received $result"
    }
}

Assert-Preflight Granted $true
$null = & $probe @options -RequireReady
$permissions.value = @(@{ actions = @('*'); dataActions = @('Microsoft.CodeSigning/identityValidations/*') })
Assert-Preflight Missing $false
try {
    $null = & $probe @options -RequireReady
    throw 'Missing permission was not blocked.'
} catch {
    if ($_.Exception.Message -notlike 'Check the endpoint*') { throw }
}
$permissions.value = @(@{ dataActions = @('*'); notDataActions = @($sign) })
Assert-Preflight Missing $false
$permissions.value += @{ dataActions = @('Microsoft.CodeSigning/certificateProfiles/*') }
Assert-Preflight Granted $true
$permissions.value[1].condition = 'conditional'
Assert-Preflight Indeterminate $false
$permissions.value = @(@{ dataActions = @($sign) })
$permissions.nextLink = 'https://example.invalid/'
Assert-Preflight Indeterminate $false
$permissions.Remove('nextLink')
$fixtureEndpoint = 'https://weu.codesigning.azure.net'
Assert-Preflight Granted $false
$fixtureEndpoint = $options.Endpoint
foreach ($name in 'includeStreetAddress', 'includePostalCode') {
    $certificate[$name] = $true
    Assert-Preflight Granted $false
    $certificate.Remove($name)
    Assert-Preflight Granted $false
    $certificate[$name] = $false
}
$options.ReleaseClientId = [guid]::NewGuid()
function Assert-RejectedIdentity {
    try {
        $null = & $probe @options -RequireReady
        throw 'Unexpected release identity was accepted.'
    } catch {
        if ($_.Exception.Message -notlike 'The active Azure CLI login*') { throw }
    }
}

Assert-RejectedIdentity
$fixtureUser = @{ type = 'servicePrincipal'; name = [guid]::NewGuid().ToString() }
Assert-RejectedIdentity
$fixtureUser.name = $options.ReleaseClientId.ToString()
$result = & $probe @options -RequireReady
if (-not $result.ReleaseIdentityVerified -or $null -ne $result.EndpointMatches) {
    throw 'Release profile checks must distinguish the configured endpoint from Azure account discovery.'
}
$certificate.includePostalCode = $true
Assert-Preflight Granted $false
$certificate.includePostalCode = $false
$options.Remove('ReleaseClientId')
$certificate.status = 'Disabled'
Assert-Preflight Granted $false
$fixtureTenant = [guid]::NewGuid()
try {
    $null = & $probe @options
    throw 'Wrong tenant was accepted.'
} catch {
    if ($_.Exception.Message -notlike 'Verify the Azure CLI*') { throw }
}
Write-Output 'Artifact Signing read-only access checks passed.'
