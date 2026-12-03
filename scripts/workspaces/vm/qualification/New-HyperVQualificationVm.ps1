#Requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$ManifestPath,
    [switch]$Create
)

$ErrorActionPreference = 'Stop'
$qualificationManifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
$qualificationAttempt = [Guid]::Parse($qualificationManifest.attempt).ToString()
$qualificationName = "gaia-computer-local-$($qualificationAttempt.Substring(0, 8))"
$qualificationParent = Join-Path $env:LOCALAPPDATA 'GAIA/workspace-qualification'
$qualificationRoot = [System.IO.Path]::GetFullPath((Join-Path $qualificationParent $qualificationAttempt))
$qualificationReceiptPath = Join-Path (Split-Path -Parent ([System.IO.Path]::GetFullPath($ManifestPath))) 'hyperv-vm-receipt.json'
$qualificationOwnsReceipt = $false
$qualificationReceipt = [ordered]@{
    attempt = $qualificationAttempt
    name = $qualificationName
    root = $qualificationRoot
    sourceManifest = [System.IO.Path]::GetFullPath($ManifestPath)
    observedAt = [DateTime]::UtcNow.ToString('o')
    status = 'PLAN_ONLY'
    cpu = 4
    memoryBytes = 8GB
    osDiskBytes = 32GB
    dataDiskBytes = 48GB
    dataFilesystemUuid = $qualificationManifest.dataUuid
    scope = 'One new qualification VM and two new disks; existing Default Switch; no existing VM, network, Docker or power configuration changes'
}

function Assert-UnaliasedQualificationPath([string]$Path) {
    $qualificationCandidate = [System.IO.Path]::GetFullPath($Path)
    while ($qualificationCandidate) {
        if (Test-Path -LiteralPath $qualificationCandidate) {
            $qualificationItem = Get-Item -LiteralPath $qualificationCandidate -Force
            if ($qualificationItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Qualification paths must not contain junctions or symlinks' }
        }
        $qualificationNext = Split-Path -Parent $qualificationCandidate
        if ($qualificationNext -eq $qualificationCandidate) { break }
        $qualificationCandidate = $qualificationNext
    }
}

try {
    if ($Create) {
        $qualificationReceiptFile = [System.IO.File]::Open($qualificationReceiptPath, [System.IO.FileMode]::CreateNew)
        $qualificationReceiptFile.Dispose()
        $qualificationOwnsReceipt = $true
    }
    [Guid]::Parse($qualificationManifest.dataUuid) | Out-Null
    Assert-UnaliasedQualificationPath $qualificationRoot
    if (Test-Path -LiteralPath $qualificationRoot) { throw 'Qualification directory already exists; never overwrite or resume a failed setup' }
    foreach ($qualificationInput in @(@{ Path = $qualificationManifest.osImage; Hash = $qualificationManifest.osImageSha256 },
                                     @{ Path = $qualificationManifest.seedIso; Hash = $qualificationManifest.seedIsoSha256 })) {
        Assert-UnaliasedQualificationPath $qualificationInput.Path
        if (-not [System.IO.Path]::IsPathRooted($qualificationInput.Path) -or -not (Test-Path -LiteralPath $qualificationInput.Path -PathType Leaf)) { throw 'Qualification input is not an existing absolute file' }
        if ($qualificationInput.Hash -notmatch '^[a-f0-9]{64}$') { throw 'Qualification input checksum is invalid' }
        if ((Get-FileHash -LiteralPath $qualificationInput.Path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $qualificationInput.Hash) { throw 'Qualification input checksum changed' }
    }
    if (-not $Create) {
        $qualificationReceipt | ConvertTo-Json -Depth 5
        return
    }
    Import-Module Hyper-V -ErrorAction Stop
    if (Get-VM -Name $qualificationName -ErrorAction SilentlyContinue) { throw 'Qualification VM name already exists; refusing reuse' }
    $qualificationSwitch = Get-VMSwitch -Id ([Guid]::Parse($qualificationManifest.switchId)) -ErrorAction Stop
    if ($qualificationSwitch.Name -ne 'Default Switch') { throw 'The inventoried Default Switch changed; no switch will be created or modified' }
    if ((Get-PSDrive -Name C).Free -lt 25GB) { throw 'Keep at least 25 GiB free before creating the sparse qualification disks' }
    New-Item -ItemType Directory -Path $qualificationRoot | Out-Null
    $qualificationOs = Join-Path $qualificationRoot 'os.vhdx'
    $qualificationData = Join-Path $qualificationRoot 'data.vhdx'
    Copy-Item -LiteralPath $qualificationManifest.osImage -Destination $qualificationOs
    if ((Get-FileHash -LiteralPath $qualificationOs -Algorithm SHA256).Hash.ToLowerInvariant() -ne $qualificationManifest.osImageSha256) { throw 'Copied qualification OS disk checksum differs' }
    Resize-VHD -Path $qualificationOs -SizeBytes 32GB
    New-VHD -Path $qualificationData -Dynamic -SizeBytes 48GB | Out-Null
    $qualificationVm = New-VM -Name $qualificationName -Generation 2 -MemoryStartupBytes 8GB -VHDPath $qualificationOs -Path $qualificationRoot -SwitchName $qualificationSwitch.Name
    $qualificationReceipt.vmId = $qualificationVm.Id.ToString()
    Set-VM -VM $qualificationVm -AutomaticStartAction Nothing -AutomaticStopAction ShutDown -Notes "GAIA isolated qualification $qualificationAttempt"
    Set-VMProcessor -VM $qualificationVm -Count 4
    Set-VMMemory -VM $qualificationVm -DynamicMemoryEnabled $false
    # Normalize only the newly created VM's empty default optical drives before assigning fixed SCSI slots.
    Get-VMDvdDrive -VM $qualificationVm | Remove-VMDvdDrive
    Add-VMHardDiskDrive -VM $qualificationVm -ControllerType SCSI -ControllerNumber 0 -ControllerLocation 1 -Path $qualificationData
    Add-VMDvdDrive -VM $qualificationVm -ControllerNumber 0 -ControllerLocation 2 -Path $qualificationManifest.seedIso
    Set-VMFirmware -VM $qualificationVm -EnableSecureBoot On -SecureBootTemplate MicrosoftUEFICertificateAuthority
    $qualificationReceipt.disks = @(Get-VMHardDiskDrive -VM $qualificationVm | Select-Object Path, ControllerType, ControllerNumber, ControllerLocation)
    $qualificationReceipt.switchId = $qualificationSwitch.Id.ToString()
    $qualificationReceipt.status = 'CREATED'
    $qualificationReceipt | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $qualificationReceiptPath -Encoding UTF8
    Start-VM -VM $qualificationVm | Out-Null
    $qualificationReceipt.status = 'STARTED_PENDING_GUEST_QUALIFICATION'
    $qualificationReceipt.network = @(Get-VMNetworkAdapter -VM $qualificationVm | Select-Object Id, MacAddress, SwitchName, IPAddresses)
} catch {
    $qualificationReceipt.status = 'FAILED_RESOURCES_RETAINED'
    $qualificationReceipt.failure = $_.Exception.Message
    throw
} finally {
    if ($Create -and $qualificationOwnsReceipt) {
        $qualificationReceipt.terminalAt = [DateTime]::UtcNow.ToString('o')
        $qualificationReceipt | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $qualificationReceiptPath -Encoding UTF8
        Write-Output $qualificationReceiptPath
    }
}
