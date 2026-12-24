#Requires -Version 7.0
# Verify failure handling with synthetic bytes and no installer transactions.
$ErrorActionPreference = 'Stop'
$lab = [IO.Directory]::CreateTempSubdirectory('AgentGuardTest-').FullName
try {
    Copy-Item -LiteralPath "$PSScriptRoot\Test-AgentGuest.ps1" -Destination $lab
    $packages = @{}
    $version = 0
    foreach ($name in 'baseline','candidate','failure','code') {
        $version++
        [IO.File]::WriteAllText("$lab\$name.msi", "Fixture $name")
        $files = if ($name -eq 'code') {
            @{ 'GaiaCode.exe' = 'C' * 64 }
        } else {
            @{ 'gaia-local-agent.exe' = 'A' * 64; 'Gaia.Agent.Tray.exe' = 'B' * 64 }
        }
        $packages[$name] = @{
            ProductCode = [guid]::NewGuid().ToString('B')
            ProductVersion = "0.3.$version"
            Files = $files
            Hash = (Get-FileHash -LiteralPath "$lab\$name.msi").Hash
        }
    }
    $original = $packages | ConvertTo-Json -Depth 5
    $original | Set-Content -LiteralPath "$lab\packages.json"
    & "$lab\Test-AgentGuest.ps1" -VerifyInputsOnly
    foreach ($case in 'agent hash','code hash','repeated identity','version order','wrong payload','missing tray') {
        $test = $original | ConvertFrom-Json
        switch ($case) {
            'agent hash'        { $test.candidate.Hash = 'E' * 64 }
            'code hash'         { $test.code.Hash = 'E' * 64 }
            'repeated identity' { $test.failure.ProductCode = $test.baseline.ProductCode }
            'version order'     { $test.baseline.ProductVersion = '0.3.9' }
            'wrong payload'     { $test.failure.Files.'gaia-local-agent.exe' = 'E' * 64 }
            'missing tray'      { $test.baseline.Files.PSObject.Properties.Remove('Gaia.Agent.Tray.exe') }
        }
        $test | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath "$lab\packages.json"
        try {
            & "$lab\Test-AgentGuest.ps1" -VerifyInputsOnly
            throw "Unexpected acceptance for $case."
        } catch {
            if ($_.Exception.Message -notmatch '^(Invalid or changed package|Expected three strictly|The rollback fixture must)') { throw }
            Write-Output "PASS Refused synthetic input ($case)."
        }
    }
    $packages.Remove('code')
    $packages | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath "$lab\packages.json"
    & "$lab\Test-AgentGuest.ps1" -VerifyInputsOnly
} finally {
    if ((Resolve-Path -LiteralPath $lab).Path -eq $lab -and
        [IO.Path]::GetDirectoryName($lab) -eq [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath()) -and
        [IO.Path]::GetFileName($lab).StartsWith('AgentGuardTest-')) {
        Remove-Item -LiteralPath $lab -Recurse -Force
    }
}
