#Requires -Version 7.2
# Offline regression checks. Do not create profiles or use signing credentials.
$ErrorActionPreference = 'Stop'
$template = Get-Content -Raw -LiteralPath "$PSScriptRoot/../../Signing/PublicTrustProfile.json" | ConvertFrom-Json
$trustSettings = $template.resources[0].properties
if ($trustSettings.profileType -cne 'PublicTrust' -or
    $trustSettings.includeStreetAddress -isnot [bool] -or $trustSettings.includeStreetAddress -or
    $trustSettings.includePostalCode -isnot [bool] -or $trustSettings.includePostalCode) {
    throw 'The release profile must explicitly omit the street address and postal code.'
}

$guard = "$PSScriptRoot/../../Signing/Test-PublisherSubject.ps1"
$publisher = 'CN="Demo, Inc.", O="Demo, Inc.", L=Example, S=Michigan, C=US'
& $guard -Subject ([Security.Cryptography.X509Certificates.X500DistinguishedName]::new($publisher))
foreach ($field in 'OID.2.5.4.9=Sample Road', 'OID.2.5.4.17=12345') {
    $name = [Security.Cryptography.X509Certificates.X500DistinguishedName]::new("$field, $publisher")
    try {
        & $guard -Subject $name
        throw 'The subject guard accepted a restricted field.'
    } catch {
        if ($_.Exception.Message -notlike 'Refusing publication*') { throw }
    }
}
Write-Output 'Public Trust template and certificate subject privacy checks passed.'
