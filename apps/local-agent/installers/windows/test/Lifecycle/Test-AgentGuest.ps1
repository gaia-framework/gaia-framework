#Requires -Version 5.1
# Only the read-only verifier is available outside a fresh Windows Sandbox.
[CmdletBinding()]
param([switch]$VerifyInputsOnly)
$ErrorActionPreference = 'Stop'
$results = 'C:\GaiaAgentResults'
if (-not $VerifyInputsOnly) {
    if ($PSScriptRoot -ne 'C:\GaiaAgentInput' -or
        [Security.Principal.WindowsIdentity]::GetCurrent().Name.Split('\')[-1] -ne 'WDAGUtilityAccount' -or
        (Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or
        -not (Test-Path -LiteralPath $results -PathType Container) -or
        (Get-ChildItem -LiteralPath $results -Force)) {
        throw 'Refusing installation outside a fresh Windows Sandbox.'
    }
}

function Assert-RollbackFiles($Packages) {
    foreach ($file in 'gaia-local-agent.exe','Gaia.Agent.Tray.exe') {
        if ($Packages.failure.Files.$file -ne $Packages.baseline.Files.$file) {
            throw 'The rollback fixture must contain the baseline payload.'
        }
    }
}

function Read-AgentInputs {
    $packages = Get-Content -LiteralPath "$PSScriptRoot\packages.json" -Raw | ConvertFrom-Json
    $names = @('baseline','candidate','failure')
    if ($packages.code) { $names += 'code' }
    $codes = @()
    $previous = [version]'0.0.0'
    foreach ($name in $names) {
        $item = $packages.$name
        if ($item.ProductCode -notmatch '^\{[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}\}$' -or
            $codes -contains $item.ProductCode -or $item.ProductVersion -notmatch '^\d+\.\d+\.\d+$' -or
            (Get-FileHash -LiteralPath "$PSScriptRoot\$name.msi").Hash -ne $item.Hash) {
            throw "Invalid or changed package for $name."
        }
        $codes += $item.ProductCode
        if ($name -eq 'code') {
            if ($item.Files.'GaiaCode.exe' -notmatch '^[0-9A-F]{64}$') { throw 'Missing Code companion.' }
            continue
        }
        if ([version]$item.ProductVersion -le $previous -or
            @($item.Files.PSObject.Properties).Count -ne 2 -or
            $item.Files.'Gaia.Agent.Tray.exe' -notmatch '^[0-9A-F]{64}$' -or
            $item.Files.'gaia-local-agent.exe' -notmatch '^[0-9A-F]{64}$') {
            throw 'Expected three strictly increasing Local Agent packages.'
        }
        $previous = [version]$item.ProductVersion
    }
    Assert-RollbackFiles $packages
    return $packages
}

if ($VerifyInputsOnly) {
    $verified = Read-AgentInputs
    Write-Output "PASS Local Agent input hashes, version order and rollback payload. Code companion $([bool]$verified.code)."
    return
}

function Invoke-Transaction($Step, $Arguments, $Failure) {
    $log = "$cache\$Step.log"
    $process = Start-Process -FilePath "$env:SystemRoot\System32\msiexec.exe" -WindowStyle Hidden -Wait -PassThru -ArgumentList (
        "$Arguments /qn /norestart /l*v $log"
    )
    Copy-Item -LiteralPath $log -Destination $results
    if ($Failure) {
        if ($process.ExitCode -ne 1603 -or -not (Select-String -LiteralPath $log -SimpleMatch $Failure -Quiet)) {
            throw "$Step did not fail as expected. Exit $($process.ExitCode)."
        }
    } elseif ($process.ExitCode -ne 0) {
        throw "$Step failed. Exit $($process.ExitCode)."
    }
    foreach ($file in $fixtures.Keys) {
        if ((Get-FileHash -LiteralPath $file).Hash -ne $fixtures[$file]) { throw 'A retained fixture changed.' }
    }
    if (Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name GaiaLocalAgentPreview -ErrorAction SilentlyContinue) {
        throw 'Unexpected startup registration without user consent.'
    }
}

function Assert-Product($Product, $Expected) {
    $related = @($installer.RelatedProducts($Product.Family))
    $directory = Join-Path $env:LOCALAPPDATA $Product.Title
    $link = Join-Path ([Environment]::GetFolderPath('Programs')) "$($Product.Title).lnk"
    $version = (Get-ItemProperty -LiteralPath $Product.Registry -Name Version -ErrorAction SilentlyContinue).Version
    if (-not $Expected) {
        if ($related.Count -ne 0 -or $version -or (Test-Path -LiteralPath $directory) -or (Test-Path -LiteralPath $link)) {
            throw "Unexpected installed state for $($Product.Title)."
        }
        return
    }
    if ($related.Count -ne 1 -or $related[0] -ne $Expected.ProductCode -or
        $version -ne $Expected.ProductVersion -or -not (Test-Path -LiteralPath $link -PathType Leaf)) {
        throw "Unexpected registration, version or shortcut for $($Product.Title)."
    }
    $files = @($Expected.Files.PSObject.Properties)
    if (@(Get-ChildItem -LiteralPath $directory -Force -File -Recurse).Count -ne $files.Count) {
        throw 'Installed payload size changed.'
    }
    foreach ($file in $files) {
        if ($file.Name -match '(^|\\)\.\.(\\|$)|[:/]|^\\' -or
            (Get-FileHash -LiteralPath (Join-Path $directory $file.Name)).Hash -ne $file.Value) {
            throw 'Unexpected installed file or hash.'
        }
    }
    $probe = Start-Process -FilePath (Join-Path $directory $Product.Exe) -WindowStyle Hidden -PassThru -ArgumentList $Product.Probe,$version
    if (-not $probe.WaitForExit(30000) -or $probe.ExitCode -ne 0) { throw "Startup failed for $($Product.Title)." }
}

try {
    $packages = Read-AgentInputs
    $installer = New-Object -ComObject WindowsInstaller.Installer
    $agent = @{
        Family='{0A1FC476-7F8B-42B8-92EF-B30A6B041699}'; Title='GAIA Local Agent Preview'
        Registry='HKCU:\Software\GAIA\LocalAgentPreview'; Exe='Gaia.Agent.Tray.exe'; Probe='--health-test'
    }
    $code = @{
        Family='{275B045D-659C-4B45-8B76-099362467939}'; Title='GAIA Code Preview'
        Registry='HKCU:\Software\GAIA\CodePreview'; Exe='GaiaCode.exe'; Probe='--package-test'
    }
    Assert-Product $agent $null
    Assert-Product $code $null
    $id = [guid]::NewGuid().ToString('N')
    $cache = [IO.Directory]::CreateDirectory("C:\AgentQA-$id").FullName
    $fixtures = @{}
    foreach ($file in "$env:LOCALAPPDATA\GAIA\QA-$id\journal.json",
        "$env:LOCALAPPDATA\GAIA\QA-$id\grants.json", "$env:USERPROFILE\Documents\Repo-$id\README.md") {
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file))
        [IO.File]::WriteAllText($file, '{"fixture":"retained"}')
        $fixtures[$file] = (Get-FileHash -LiteralPath $file).Hash
    }
    foreach ($name in 'baseline','candidate','failure','code') {
        if (-not $packages.$name) { continue }
        Copy-Item -LiteralPath "$PSScriptRoot\$name.msi" -Destination $cache
        if ((Get-FileHash -LiteralPath "$cache\$name.msi").Hash -ne $packages.$name.Hash) { throw 'Guest MSI changed.' }
    }
    Invoke-Transaction install "/i $cache\baseline.msi"
    Assert-Product $agent $packages.baseline
    if ($packages.code) {
        Invoke-Transaction companion "/i $cache\code.msi"
        Assert-Product $code $packages.code
    }
    Invoke-Transaction upgrade "/i $cache\candidate.msi"
    Assert-Product $agent $packages.candidate
    Invoke-Transaction downgrade "/i $cache\baseline.msi" 'A later version of GAIA Local Agent Preview is installed.'
    Assert-Product $agent $packages.candidate
    Invoke-Transaction rollback "/i $cache\failure.msi" 'CustomAction CheckAgent returned actual error code 41'
    Assert-Product $agent $packages.candidate
    if ($packages.code) {
        Assert-Product $code $packages.code
        Invoke-Transaction removeCode "/x $($packages.code.ProductCode)"
        Assert-Product $code $null
        Assert-Product $agent $packages.candidate
        Invoke-Transaction reinstallCode "/i $cache\code.msi"
        Assert-Product $code $packages.code
    }
    Invoke-Transaction removeAgent "/x $($packages.candidate.ProductCode)"
    Assert-Product $agent $null
    if ($packages.code) {
        Assert-Product $code $packages.code
        Invoke-Transaction cleanupCode "/x $($packages.code.ProductCode)"
        Assert-Product $code $null
    }
    "PASS Local Agent install, upgrade, downgrade rejection, rollback, removal and retained fixtures. Independent Code removal $([bool]$packages.code)." |
        Set-Content -LiteralPath "$results\result.txt"
} catch {
    "FAIL $($_.Exception.Message)" | Set-Content -LiteralPath "$results\result.txt"
    throw
}
