#Requires -Version 7.2
# Negative cases only. No Azure CLI, signing tools or network required.
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'Use PowerShell on Windows.' }
$folder = [IO.Directory]::CreateTempSubdirectory('gaia-release-test-').FullName
$manifest = Join-Path $folder 'approved.json'
$entry = Join-Path $PSScriptRoot '../../Signing/Invoke-WindowsReleaseSigning.ps1'
$oldCI = $env:CI

# Text fixtures are not executable files. Simulate unsigned status only in
# this test so the real hash and file selection checks run on both inputs.
function Get-AuthenticodeSignature([string] $LiteralPath) {
    if ($LiteralPath -notin $agent, $tray) { throw 'Unexpected signature request.' }
    [pscustomobject]@{ Status = 'NotSigned' }
}

function Assert-RejectedBatch([string] $Expected, [switch] $Manual) {
    try {
        & $entry -Product Agent -Stage Payload -Directory $folder -ApprovedManifest $manifest -Manual:$Manual
        throw 'Unexpected batch success.'
    } catch {
        if ($_.Exception.Message -notlike $Expected) { throw }
    }
}

try {
    $env:CI = 'true'
    Assert-RejectedBatch 'Manual signing*' -Manual

    $agent = Join-Path $folder 'gaia-local-agent.exe'
    $tray = Join-Path $folder 'Gaia.Agent.Tray.exe'
    Set-Content -LiteralPath $agent -Value 'Unsigned test input'
    Set-Content -LiteralPath $tray -Value 'Second test input'
    $approved = @{
        'gaia-local-agent.exe' = (Get-FileHash -LiteralPath $agent).Hash
        'Gaia.Agent.Tray.exe' = (Get-FileHash -LiteralPath $tray).Hash
    }

    $approved | ConvertTo-Json | Set-Content -LiteralPath $manifest
    Add-Content -LiteralPath $tray -Value 'changed after review'
    Assert-RejectedBatch 'Expected the approved unsigned file for Gaia.Agent.Tray.exe*'

    $approved['other.exe'] = $approved['Gaia.Agent.Tray.exe']
    $approved | ConvertTo-Json | Set-Content -LiteralPath $manifest
    Assert-RejectedBatch 'Provide exactly the approved files*'
    $approved.Remove('Gaia.Agent.Tray.exe')
    $approved | ConvertTo-Json | Set-Content -LiteralPath $manifest
    Assert-RejectedBatch 'Missing or invalid approved hash for Gaia.Agent.Tray.exe*'
    if ((Get-FileHash -LiteralPath $agent).Hash -ne $approved['gaia-local-agent.exe']) {
        throw 'The first file changed before the batch passed approval checks.'
    }
    Write-Output 'Release batch rejection checks passed.'
} finally {
    $env:CI = $oldCI
    if ((Resolve-Path -LiteralPath $folder).Path -eq $folder -and
        [IO.Path]::GetFileName($folder).StartsWith('gaia-release-test-')) {
        Remove-Item -LiteralPath $folder -Force -Recurse
    }
}
