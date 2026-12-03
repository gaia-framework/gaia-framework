#Requires -Version 5.1
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$qualificationRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../../..'))
$qualificationOutput = Join-Path $qualificationRoot 'out/validation'
New-Item -ItemType Directory -Path $qualificationOutput -Force | Out-Null
$qualificationId = [Guid]::NewGuid().ToString()
$qualificationPath = Join-Path $qualificationOutput "hyperv-host-inventory-$qualificationId.json"
$qualificationReceipt = [ordered]@{
    id = $qualificationId
    observedAt = [DateTime]::UtcNow.ToString('o')
    status = 'FAILED'
    scope = 'Read-only Hyper-V inventory; no VM, switch, disk, Docker, power or host configuration changes'
}
try {
    Import-Module Hyper-V -ErrorAction Stop
    # These queries require Hyper-V management rights. Do not change group membership here.
    $qualificationVms = @(Get-VM -ErrorAction Stop)
    $qualificationSwitches = @(Get-VMSwitch -ErrorAction Stop)
    $qualificationReceipt.vms = @($qualificationVms | Select-Object Name, Id, State, Generation, ProcessorCount, MemoryAssigned)
    $qualificationReceipt.switches = @($qualificationSwitches | Select-Object Name, Id, SwitchType)
    $qualificationReceipt.host = Get-VMHost -ErrorAction Stop | Select-Object VirtualHardDiskPath, VirtualMachinePath
    $qualificationReceipt.status = 'PASS'
} catch {
    $qualificationReceipt.failure = $_.Exception.Message
} finally {
    $qualificationReceipt | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $qualificationPath -Encoding UTF8
    Write-Output $qualificationPath
}
if ($qualificationReceipt.status -ne 'PASS') { throw 'Hyper-V inventory requires an authorized Administrator or Hyper-V Administrators session; see the receipt.' }
