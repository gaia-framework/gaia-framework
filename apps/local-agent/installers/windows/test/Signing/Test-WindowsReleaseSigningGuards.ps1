#Requires -Version 7.2
# Negative cases only. No Azure CLI, signing tools or network required.
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Use PowerShell on Windows.' }
$folder = [IO.Directory]::CreateTempSubdirectory('gaia-release-test-').FullName
$manifest = Join-Path $folder 'approved.json'
$entry = Join-Path $PSScriptRoot '../../Signing/Invoke-WindowsReleaseSigning.ps1'
$oldCI = $env:CI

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
    # Exercise the real Authenticode check with two distinct unsigned PE files.
    # Neither fixture is run, and all cases fail before the signing stage.
    Add-Type -TypeDefinition 'public sealed class UnsignedAgent {}' -OutputAssembly $agent
    Add-Type -TypeDefinition 'public sealed class UnsignedTray {}' -OutputAssembly $tray
    foreach ($file in $agent, $tray) {
        if ((Get-AuthenticodeSignature -LiteralPath $file).Status -ne 'NotSigned') {
            throw 'Expected an unsigned test fixture.'
        }
    }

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
