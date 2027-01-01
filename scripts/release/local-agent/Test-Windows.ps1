#Requires -Version 7.4
# Exercise the handoff without downloading signing tools, running a payload or signing.
$ErrorActionPreference = 'Stop'
$entry = "$PSScriptRoot/Windows.ps1"
$lab = [IO.Directory]::CreateTempSubdirectory('gaia-msi-test-').FullName
$original = $env:GITHUB_REPOSITORY, $env:GITHUB_REF, $env:GITHUB_SHA
$inputPaths = @{
    PayloadDirectory = "$lab/payload"
    OutputDirectory = "$lab/downloads"
    ExpectedPayloadSha256 = '0' * 64
    Release = $true
}

function Assert-RejectedRelease([string] $Version, [string] $Reason) {
    try {
        & $entry -Version $Version @inputPaths
        throw 'Unexpected signing request.'
    } catch {
        if ($_.Exception.Message -notlike $Reason) { throw }
    }
    if (Test-Path -LiteralPath $inputPaths.OutputDirectory) { throw 'Invalid input produced release files.' }
}

try {
    $env:GITHUB_REPOSITORY = 'gaia-framework/gaia-framework'
    $env:GITHUB_SHA = 'a' * 40
    $env:GITHUB_REF = 'refs/heads/main'
    foreach ($version in '1.2', '1.02.3', '1.0.0.0', '1.2.3-beta', '256.0.1', '1.256.0', '1.2.65536') {
        Assert-RejectedRelease $version 'Expected a stable MSI version*'
    }
    Assert-RejectedRelease '1.2.3' 'Signing requires*'
    $env:GITHUB_REF = 'refs/tags/v1.2.3'
    Assert-RejectedRelease '1.2.4' 'Signing requires*'
    $env:GITHUB_REPOSITORY = 'example/fork'
    Assert-RejectedRelease '1.2.3' 'Signing requires*'
    $env:GITHUB_REPOSITORY = 'gaia-framework/gaia-framework'

    $path = [IO.Directory]::CreateDirectory($inputPaths.PayloadDirectory).FullName
    [IO.File]::WriteAllText("$path/gaia-local-agent.exe", 'fixture')
    Assert-RejectedRelease '1.2.3' 'Expected a dedicated directory*'
    [IO.File]::WriteAllText("$path/Gaia.Agent.Tray.exe", 'fixture')
    Assert-RejectedRelease '1.2.3' 'Windows payload does not match*'
    [IO.File]::WriteAllText("$path/extra.dll", 'unexpected')
    Assert-RejectedRelease '1.2.3' 'Expected a dedicated directory*'
    Write-Output 'Windows release version, origin, payload and digest guard tests passed.'
} finally {
    $env:GITHUB_REPOSITORY, $env:GITHUB_REF, $env:GITHUB_SHA = $original
    if ((Resolve-Path -LiteralPath $lab).Path -eq $lab -and [IO.Path]::GetFileName($lab).StartsWith('gaia-msi-test-')) {
        Remove-Item -LiteralPath $lab -Recurse -Force
    }
}
