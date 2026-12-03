#Requires -Version 7.5
# Used only when an enrolled observer has positively measured an unrelated missing
# disk registration. The caller must bind its slot and NTFS identities, hold the
# selected media and repeat the inventory before handing over an observation.
function Assert-WindowsInactiveRegistrationObservation {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][guid]$GuardedVmId,
        [Parameter(Mandatory)][guid]$SelectedOwnerId,
        [Parameter(Mandatory)][ValidateSet('Off', 'Saved')][string]$SelectedState,
        [Parameter(Mandatory)][ValidateSet(3, 6, 32769)][uint16]$SelectedEnabledState,
        [Parameter(Mandatory)][object]$Vm,
        [Parameter(Mandatory)][object]$ComputerSystem,
        [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Workers,
        [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$WorkerOwners
    )

    Set-StrictMode -Version Latest
    function IsUnsignedObservation($Value) {
        return ($Value -is [uint16] -or $Value -is [uint32] -or $Value -is [uint64] -or
            $Value -is [int] -or $Value -is [long]) -and $Value -ge 0
    }
    if ($GuardedVmId -eq [guid]::Empty -or $SelectedOwnerId -eq [guid]::Empty -or $GuardedVmId -eq $SelectedOwnerId) {
        throw 'The missing registration must belong to a separately selected Computer.'
    }

    # Get-VM and the separately queried Msvm_ComputerSystem must identify the same
    # machine. Strict mode makes an omitted provider property an error. Some
    # stopped VMs genuinely return a null ProcessID or TransitioningToState.
    if ([guid]$Vm.Id -ne $SelectedOwnerId -or [guid]$ComputerSystem.Name -ne $SelectedOwnerId) {
        throw 'Hyper-V and VMMS must identify the selected registration owner.'
    }
    if (($SelectedState -ceq 'Off' -and $SelectedEnabledState -ne 3) -or
        ($SelectedState -ceq 'Saved' -and $SelectedEnabledState -notin 6, 32769) -or
        $Vm.State.ToString() -cne $SelectedState -or -not (IsUnsignedObservation $ComputerSystem.EnabledState) -or
        $ComputerSystem.EnabledState -ne $SelectedEnabledState) {
        throw 'The current Hyper-V and VMMS states differ from the selected inactive state.'
    }

    $status = @($ComputerSystem.OperationalStatus)
    if (-not (IsUnsignedObservation $ComputerSystem.RequestedState) -or $ComputerSystem.RequestedState -ne 5 -or
        $null -ne $ComputerSystem.TransitioningToState -or $status.Count -ne 1 -or
        -not (IsUnsignedObservation $status[0]) -or $status[0] -ne 2) {
        throw 'The registration owner has a pending request, transition or unhealthy status.'
    }
    if ($null -ne $ComputerSystem.ProcessID -and
        (-not (IsUnsignedObservation $ComputerSystem.ProcessID) -or $ComputerSystem.ProcessID -ne 0)) {
        throw 'VMMS reports a process for the inactive registration owner.'
    }

    # Cross-check both provider inventories. A missing, duplicated or reassigned
    # process invalidates this observation, including a race between the queries.
    $ownersByProcess = [Collections.Generic.Dictionary[uint32,guid]]::new()
    $ownerIds = [Collections.Generic.HashSet[guid]]::new()
    foreach ($owner in $WorkerOwners) {
        $ownerId = [guid]::Empty
        if ($null -eq $owner -or -not [guid]::TryParseExact([string]$owner.Name, 'D', [ref]$ownerId) -or
            $ownerId -eq [guid]::Empty -or $ownerId -eq $SelectedOwnerId -or
            -not (IsUnsignedObservation $owner.ProcessID) -or $owner.ProcessID -eq 0 -or
            -not $ownersByProcess.TryAdd($owner.ProcessID, $ownerId) -or -not $ownerIds.Add($ownerId)) {
            throw 'VMMS could not identify a distinct foreign owner for each live worker.'
        }
    }

    $guidPattern = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
    $argumentPattern = '(?:"(?<value>[^"\p{Cc}]*)"|(?<value>[^\s"\p{Cc}]+))'
    foreach ($worker in $Workers) {
        if ($null -eq $worker -or $worker.Name -ine 'vmwp.exe' -or
            -not (IsUnsignedObservation $worker.ProcessId) -or -not $ownersByProcess.ContainsKey($worker.ProcessId) -or
            [string]::IsNullOrWhiteSpace($worker.CommandLine)) {
            throw 'The Hyper-V worker inventory contains an unidentified process.'
        }
        $command = $worker.CommandLine
        $executable = [regex]::Match($command, '^[ \t]*(?:"(?<path>[^"\p{Cc}]+)"|(?<path>[^\s"\p{Cc}]+))(?=[ \t])')
        if (-not $executable.Success -or [IO.Path]::GetFileName($executable.Groups['path'].Value) -ine 'vmwp.exe') {
            throw 'The worker command line does not identify the expected Hyper-V executable.'
        }
        $arguments = $command.Substring($executable.Length)
        $ids = [regex]::Matches($arguments, $guidPattern, [Text.RegularExpressions.RegexOptions]::IgnoreCase)
        if ($ids.Count -ne 1 -or $arguments -notmatch ('^(?:[ \t]+' + $argumentPattern + ')+[ \t]*\z') -or
            [guid]$ids[0].Value -ne $ownersByProcess[$worker.ProcessId]) {
            throw 'The worker command line must identify the same single VM as its VMMS process ID.'
        }
        $expectedId = $ids[0].Value
        $values = @([regex]::Matches($arguments, $argumentPattern) | ForEach-Object { $_.Groups['value'].Value })
        if ($values -inotcontains $expectedId -and $values -inotcontains "{$expectedId}") {
            throw 'The worker VM identifier must be a complete command-line argument.'
        }
        [void]$ownersByProcess.Remove($worker.ProcessId)
    }
    if ($ownersByProcess.Count -ne 0) {
        throw 'The VMMS worker inventory changed or is incomplete.'
    }
}

function Assert-WindowsInactiveRegistrationOwner {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][guid]$GuardedVmId,
        [Parameter(Mandatory)][guid]$SelectedOwnerId,
        [Parameter(Mandatory)][ValidateSet('Off', 'Saved')][string]$SelectedState,
        [Parameter(Mandatory)][ValidateSet(3, 6, 32769)][uint16]$SelectedEnabledState
    )

    $vm = @(Hyper-V\Get-VM -Id $SelectedOwnerId -ErrorAction Stop)
    $identityFilter = "Name='$($SelectedOwnerId.ToString('D'))'"
    $computer = @(Get-CimInstance -Namespace root/virtualization/v2 -ClassName Msvm_ComputerSystem -Filter $identityFilter `
        -Property Name, EnabledState, RequestedState, TransitioningToState, OperationalStatus, ProcessID -ErrorAction Stop)
    if ($vm.Count -ne 1 -or $computer.Count -ne 1) {
        throw 'Hyper-V and VMMS must each return one instance of the selected Computer.'
    }
    $workers = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='vmwp.exe'" -Property Name, ProcessId, CommandLine -ErrorAction Stop)
    $workerOwners = @(Get-CimInstance -Namespace root/virtualization/v2 -ClassName Msvm_ComputerSystem -Filter 'ProcessID > 0' -Property Name, ProcessID -ErrorAction Stop)
    Assert-WindowsInactiveRegistrationObservation @PSBoundParameters -Vm $vm[0] -ComputerSystem $computer[0] -Workers $workers -WorkerOwners $workerOwners
}
