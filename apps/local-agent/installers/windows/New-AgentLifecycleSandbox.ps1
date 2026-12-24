#Requires -Version 7.0
# Prepare a new offline guest. The host only reads MSI tables and probes private extractions.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Baseline,
    [Parameter(Mandatory)][string]$Candidate,
    [Parameter(Mandatory)][string]$RollbackFixture,
    [Parameter(Mandatory)][string]$Destination,
    [string]$CodeInput,
    [string]$Wix = "$HOME\.nuget\packages\wixtoolset.sdk\5.0.2\tools\net472\x64\wix.exe"
)
$ErrorActionPreference = 'Stop'
$family = '{0A1FC476-7F8B-42B8-92EF-B30A6B041699}'
$installer = New-Object -ComObject WindowsInstaller.Installer
$lab = Join-Path (Resolve-Path -LiteralPath $Destination).ProviderPath ('AgentSandbox-' + [guid]::NewGuid().ToString('N'))
$inputDir = [IO.Directory]::CreateDirectory("$lab\input").FullName
$results = [IO.Directory]::CreateDirectory("$lab\results").FullName

function Read-AgentTable($Database, $Table, $Columns) {
    $rows = @{}
    $view = $Database.OpenView("SELECT * FROM $Table")
    [void]$view.Execute()
    while ($row = $view.Fetch()) {
        $values = foreach ($column in 2..$Columns) { $row.StringData($column) }
        $rows.Add($row.StringData(1), ($values -join '|'))
    }
    [void]$view.Close()
    return $rows
}

function Assert-AgentTransaction($Database, $Version) {
    $conditions = Read-AgentTable $Database LaunchCondition 2
    $actions = Read-AgentTable $Database CustomAction 4
    $steps = Read-AgentTable $Database InstallExecuteSequence 3
    if (-not $conditions.ContainsKey('Installed OR NOT RollbackDisabled') -or
        -not $conditions.ContainsKey('NOT WIX_DOWNGRADE_DETECTED') -or
        $actions.Count -ne 2 -or $actions.CheckAgent -ne "1042|TrayExe|--health-test $Version" -or
        $actions.RemoveTrayLogin -ne '1106|TrayExe|--remove-login' -or
        $steps.CheckAgent -notmatch '^NOT REMOVE AND NOT Installed\|\d+$' -or
        $steps.RemoveTrayLogin -notmatch '^REMOVE="ALL" AND NOT UPGRADINGPRODUCTCODE\|\d+$') {
        throw 'Unexpected Local Agent upgrade or removal conditions.'
    }
    $previous = 0
    foreach ($name in 'FindRelatedProducts','LaunchConditions','InstallInitialize','RemoveExistingProducts',
        'RemoveTrayLogin','RemoveFiles','InstallFiles','CheckAgent','InstallFinalize') {
        if (-not $steps[$name]) { throw "Missing $name." }
        $sequence = [int]$steps[$name].Split('|')[-1]
        if ($sequence -le $previous) { throw "Unexpected install order at $name." }
        $previous = $sequence
    }
    $ranges = @{}
    $view = $Database.OpenView('SELECT * FROM Upgrade')
    [void]$view.Execute()
    while ($row = $view.Fetch()) {
        if ($row.StringData(1) -ne $family -or $row.StringData(4) -or $row.StringData(6)) {
            throw 'Unexpected upgrade family or partial removal.'
        }
        $ranges.Add($row.StringData(7), ($row.StringData(2), $row.StringData(3), $row.StringData(5) -join '|'))
    }
    [void]$view.Close()
    if ($ranges.Count -ne 2 -or $ranges.WIX_UPGRADE_DETECTED -ne "|$Version|1" -or
        $ranges.WIX_DOWNGRADE_DETECTED -ne "$Version||2") { throw 'Unexpected upgrade boundaries.' }
}

function Assert-TrayHealth($Exe, $Version, $Expected) {
    $probe = Start-Process -FilePath $Exe -ArgumentList '--health-test',$Version -WindowStyle Hidden -PassThru
    if (-not $probe.WaitForExit(30000)) { $probe.Kill(); throw 'Tray probe timed out.' }
    if ($probe.ExitCode -ne $Expected) { throw "Tray probe for $Version exited $($probe.ExitCode), expected $Expected." }
}

function Test-AgentInput($Name, $Path, $Original) {
    $file = "$inputDir\$Name.msi"
    Copy-Item -LiteralPath $Path -Destination $file
    $db = $installer.OpenDatabase($file, 0)
    $identity = Read-AgentTable $db Property 2
    $version = $identity.ProductVersion
    if ($identity.ProductName -ne 'GAIA Local Agent Preview' -or $identity.UpgradeCode -ne $family -or
        $identity.ALLUSERS -or $identity.DISABLEROLLBACK -or $version -notmatch '^\d+\.\d+\.\d+$') {
        throw 'Expected the per-user Local Agent Preview installer.'
    }
    Assert-AgentTransaction $db $version
    $unpack = [IO.Directory]::CreateTempSubdirectory('AgentProbe-').FullName
    try {
        & $Wix msi decompile $file -x "$unpack\payload" -o "$unpack\contract.wxs" | Out-Host
        if ($LASTEXITCODE) { throw 'MSI extraction failed.' }
        [xml]$xml = Get-Content -LiteralPath "$unpack\contract.wxs" -Raw
        $entries = $xml.SelectNodes("//*[local-name()='File']")
        if ($entries.Count -ne 2) { throw 'Expected only the agent and tray.' }
        $hashes = @{}
        foreach ($entry in $entries) {
            $id = $entry.GetAttribute('Id')
            $leaf = $entry.GetAttribute('Name')
            if (@{AgentExe='gaia-local-agent.exe';TrayExe='Gaia.Agent.Tray.exe'}[$id] -ne $leaf -or
                $entry.ParentNode.ParentNode.Id -ne 'INSTALLFOLDER') { throw 'Unexpected installer payload.' }
            Copy-Item -LiteralPath "$unpack\payload\File\$id" -Destination "$unpack\$leaf"
            $hashes.Add($leaf, (Get-FileHash -LiteralPath "$unpack\$leaf").Hash)
        }
        $tray = "$unpack\Gaia.Agent.Tray.exe"
        if ($Name -eq 'failure') {
            Assert-TrayHealth $tray $Original.ProductVersion 0
            Assert-TrayHealth $tray $version 41
        } else {
            Assert-TrayHealth $tray $version 0
            Assert-TrayHealth $tray '0.0.0' 41
        }
        Write-Host "PASS $Name $version compiled transaction, runtime and tray health probes."
        return @{ ProductCode=$identity.ProductCode; ProductVersion=$version; Files=$hashes; Hash=(Get-FileHash -LiteralPath $file).Hash }
    } finally {
        if ((Resolve-Path -LiteralPath $unpack).Path -eq $unpack -and
            [IO.Path]::GetDirectoryName($unpack) -eq [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath()) -and
            [IO.Path]::GetFileName($unpack).StartsWith('AgentProbe-')) {
            Remove-Item -LiteralPath $unpack -Recurse -Force
        }
    }
}

$packages = @{}
$packages.baseline = Test-AgentInput baseline $Baseline
$packages.candidate = Test-AgentInput candidate $Candidate
$packages.failure = Test-AgentInput failure $RollbackFixture $packages.baseline
if ($CodeInput) {
    $packages.code = (Get-Content -LiteralPath "$CodeInput\packages.json" -Raw | ConvertFrom-Json).candidate
    Copy-Item -LiteralPath "$CodeInput\candidate.msi" -Destination "$inputDir\code.msi"
    $codeIdentity = Read-AgentTable ($installer.OpenDatabase("$inputDir\code.msi", 0)) Property 2
    if ($codeIdentity.UpgradeCode -ne '{275B045D-659C-4B45-8B76-099362467939}' -or
        $codeIdentity.ProductCode -ne $packages.code.ProductCode -or $codeIdentity.ALLUSERS -or
        $codeIdentity.ProductVersion -ne $packages.code.ProductVersion) { throw 'Unexpected Code package.' }
}
$packages | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath "$inputDir\packages.json" -Encoding utf8
Copy-Item -LiteralPath "$PSScriptRoot\Test-AgentGuest.ps1" -Destination $inputDir
& "$inputDir\Test-AgentGuest.ps1" -VerifyInputsOnly
$source = [Security.SecurityElement]::Escape($inputDir)
$output = [Security.SecurityElement]::Escape($results)
@"
<Configuration>
  <Networking>Disable</Networking>
  <ClipboardRedirection>Disable</ClipboardRedirection>
  <MappedFolders>
    <MappedFolder>
      <HostFolder>$source</HostFolder>
      <SandboxFolder>C:\GaiaAgentInput</SandboxFolder>
      <ReadOnly>true</ReadOnly>
    </MappedFolder>
    <MappedFolder>
      <HostFolder>$output</HostFolder>
      <SandboxFolder>C:\GaiaAgentResults</SandboxFolder>
      <ReadOnly>false</ReadOnly>
    </MappedFolder>
  </MappedFolders>
  <LogonCommand>
    <Command>powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File C:\GaiaAgentInput\Test-AgentGuest.ps1</Command>
  </LogonCommand>
</Configuration>
"@ | Set-Content -LiteralPath "$lab\Agent.wsb" -Encoding utf8
Write-Output "Prepared $lab\Agent.wsb. No installation was run."
