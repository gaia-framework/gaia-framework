#Requires -Version 5.1
[CmdletBinding()]
param([Parameter(Mandatory = $true)][string]$ManifestPath, [switch]$Create)

$ErrorActionPreference = 'Stop'
$diskManifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
$diskAttempt = [Guid]::Parse($diskManifest.attempt).ToString()
$vmAttempt = [Guid]::Parse($diskManifest.vmAttempt).ToString()
$diskRoot = [System.IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA "GAIA/workspace-qualification/$vmAttempt"))
$diskPath = Join-Path $diskRoot "data-$diskAttempt.vhdx"
$diskReceiptPath = Join-Path (Split-Path -Parent ([System.IO.Path]::GetFullPath($ManifestPath))) 'hyperv-data-disk-receipt.json'
$diskReceipt = [ordered]@{ attempt = $diskAttempt; vmAttempt = $vmAttempt; vmId = $diskManifest.vmId
    path = $diskPath; sizeBytes = 4GB; controllerNumber = 0; controllerLocation = 3
    status = 'PLAN_ONLY'; observedAt = [DateTime]::UtcNow.ToString('o')
    helperSha256 = (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash.ToLowerInvariant()
    scope = 'One new sparse data disk on the existing owned qualification VM; existing disks, failed evidence, VM settings and all networks stay intact' }
$ownsReceipt = $false

function Assert-OrdinaryPath([string]$Path) {
    $candidate = [System.IO.Path]::GetFullPath($Path)
    while ($candidate) {
        if (Test-Path -LiteralPath $candidate) {
            if ((Get-Item -LiteralPath $candidate -Force).Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Qualification path is aliased' }
        }
        $parent = Split-Path -Parent $candidate
        if ($candidate -eq $parent) { break }
        $candidate = $parent
    }
}

try {
    Assert-OrdinaryPath $diskRoot
    if (-not (Test-Path -LiteralPath $diskRoot -PathType Container)) { throw 'The owned VM directory is unavailable' }
    if (Test-Path -LiteralPath $diskPath) { throw 'Never overwrite or resume a qualification disk attempt' }
    if (-not $Create) { $diskReceipt | ConvertTo-Json -Depth 6; return }
    $receiptFile = [System.IO.File]::Open($diskReceiptPath, [System.IO.FileMode]::CreateNew)
    $receiptFile.Dispose(); $ownsReceipt = $true
    Import-Module Hyper-V -ErrorAction Stop
    $vm = Get-VM -Id ([Guid]::Parse($diskManifest.vmId)) -ErrorAction Stop
    if ($vm.Name -ne "gaia-computer-local-$($vmAttempt.Substring(0, 8))" -or $vm.Notes -ne "GAIA isolated qualification $vmAttempt") { throw 'VM ownership changed' }
    $before = @(Get-VMHardDiskDrive -VM $vm)
    $diskReceipt.before = @($before | Select-Object Path, ControllerType, ControllerNumber, ControllerLocation)
    $occupied = @($before) + @(Get-VMDvdDrive -VM $vm)
    if ($occupied | Where-Object { $_.ControllerNumber -eq 0 -and $_.ControllerLocation -eq 3 }) { throw 'The dedicated new SCSI slot is occupied' }
    foreach ($existing in $before) {
        if ([System.IO.Path]::GetFullPath((Split-Path -Parent $existing.Path)) -ne $diskRoot) { throw 'VM contains an unexpected disk binding' }
    }
    # This component campaign writes kilobytes. Bound even full disk growth to 4 GiB
    # and retain 8 GiB host reserve; do not copy another OS or pull new guest images.
    if ((Get-PSDrive -Name C).Free -lt 12GB) { throw 'The bounded 4 GiB qualification disk requires another 8 GiB host reserve' }
    $created = New-VHD -Path $diskPath -Dynamic -SizeBytes 4GB
    $diskReceipt.diskIdentifier = $created.DiskIdentifier.ToString()
    Add-VMHardDiskDrive -VM $vm -ControllerType SCSI -ControllerNumber 0 -ControllerLocation 3 -Path $diskPath
    $after = @(Get-VMHardDiskDrive -VM $vm)
    if ($after.Count -ne $before.Count + 1) { throw 'Unexpected VM disk inventory change' }
    foreach ($existing in $before) {
        if (-not ($after | Where-Object { $_.Path -eq $existing.Path -and $_.ControllerNumber -eq $existing.ControllerNumber -and $_.ControllerLocation -eq $existing.ControllerLocation })) { throw 'An original disk binding changed' }
    }
    $diskReceipt.after = @($after | Select-Object Path, ControllerType, ControllerNumber, ControllerLocation)
    $diskReceipt.status = 'ATTACHED_NEW_UNFORMATTED_DISK'
} catch {
    $diskReceipt.status = 'FAILED_RESOURCES_RETAINED'; $diskReceipt.failure = $_.Exception.Message
    throw
} finally {
    if ($Create -and $ownsReceipt) {
        $diskReceipt.terminalAt = [DateTime]::UtcNow.ToString('o')
        $diskReceipt | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $diskReceiptPath -Encoding UTF8
        Write-Output $diskReceiptPath
    }
}
