#Requires -Version 7.5
. (Join-Path $PSScriptRoot 'Assert-WindowsInactiveRegistrationOwner.ps1')

function New-TestRegistrationObservation {
    $owner = [guid]'62f1aada-ca18-4e60-a738-05e50a657b40'
    @{
        GuardedVmId = [guid]'f45f23a6-9f37-427d-a581-bf8eb1084d2d'
        SelectedOwnerId = $owner
        SelectedState = 'Saved'
        SelectedEnabledState = 6
        Vm = [pscustomobject]@{ Id = $owner; State = 'Saved' }
        ComputerSystem = [pscustomobject]@{
            Name = $owner.ToString('D').ToUpperInvariant()
            EnabledState = [uint16]6
            RequestedState = [uint16]5
            TransitioningToState = $null
            OperationalStatus = [uint16[]]@(2)
            ProcessID = $null
        }
        Workers = @([pscustomobject]@{ Name = 'vmwp.exe'; ProcessId = [uint32]31; CommandLine = 'vmwp.exe b1bdbd7e-67c1-46d6-b5af-bb15e24d6963' })
        WorkerOwners = @([pscustomobject]@{ Name = 'b1bdbd7e-67c1-46d6-b5af-bb15e24d6963'; ProcessID = [uint32]31 })
    }
}

function Test-RejectedRegistration($Parameters) {
    try { Assert-WindowsInactiveRegistrationObservation @Parameters }
    catch { return $true }
    return $false
}

Describe 'Unrelated inactive Hyper-V disk registration' {
    It 'accepts the observed Saved/6 and Off/3 tuples with a null VMMS PID and no matching worker' {
        $parameters = New-TestRegistrationObservation
        Assert-WindowsInactiveRegistrationObservation @parameters
        $parameters.Workers[0].CommandLine = '"C:\Windows\System32\vmwp.exe" "{B1BDBD7E-67C1-46D6-B5AF-BB15E24D6963}" 0'
        Assert-WindowsInactiveRegistrationObservation @parameters
        $parameters.SelectedState = 'Off'
        $parameters.Vm.State = 'Off'
        $parameters.SelectedEnabledState = 3
        $parameters.ComputerSystem.EnabledState = [uint16]3
        $parameters.Workers = @()
        $parameters.WorkerOwners = @()
        Assert-WindowsInactiveRegistrationObservation @parameters
    }

    It 'requires a unique matching VMMS owner for each worker process and command line' {
        foreach ($change in @(
            { param($p) $p.Workers[0].CommandLine = 'vmwp.exe' },
            { param($p) $p.Workers[0].CommandLine += ' '+[guid]::NewGuid().ToString('D') },
            { param($p) $p.Workers[0].CommandLine = 'vmwp.exe bogus'+$p.WorkerOwners[0].Name },
            { param($p) $p.Workers[0].CommandLine = 'vmwp.exe "'+$p.WorkerOwners[0].Name },
            { param($p) $p.Workers[0].CommandLine = 'vmwp.exe "other '+$p.WorkerOwners[0].Name+' flags"' },
            { param($p) $p.Workers[0].CommandLine += ' "truncated' },
            { param($p) $p.Workers[0].CommandLine = 'other.exe '+$p.WorkerOwners[0].Name },
            { param($p) $p.WorkerOwners[0].Name = [guid]::NewGuid().ToString('D') },
            { param($p) $p.WorkerOwners[0].Name = $p.SelectedOwnerId.ToString('D') },
            { param($p) $p.WorkerOwners[0].ProcessID = 13 },
            { param($p) $p.WorkerOwners += $p.WorkerOwners[0] },
            { param($p) $p.Workers += $p.Workers[0] },
            { param($p) $p.WorkerOwners = @() },
            { param($p) $p.Workers = @() },
            { param($p) $p.WorkerOwners = $null }
        )) {
            $parameters = New-TestRegistrationObservation
            & $change $parameters
            (Test-RejectedRegistration $parameters) | Should Be $true
        }
    }

    It 'requires a single, separately selected owner and the full current state' {
        foreach ($change in @(
            { param($p) $p.GuardedVmId = $p.SelectedOwnerId },
            { param($p) $p.SelectedOwnerId = [guid]::Empty },
            { param($p) $p.Vm.Id = [guid]::NewGuid() },
            { param($p) $p.ComputerSystem.Name = [guid]::NewGuid().ToString() },
            { param($p) $p.Vm.State = 'Running' },
            { param($p) $p.SelectedState = 'Off' },
            { param($p) $p.SelectedEnabledState = 3 },
            { param($p) $p.ComputerSystem.EnabledState = 32769 },
            { param($p) $p.ComputerSystem.EnabledState = '6' },
            { param($p) $p.ComputerSystem.RequestedState = 2 },
            { param($p) $p.ComputerSystem.TransitioningToState = 2 },
            { param($p) $p.ComputerSystem.OperationalStatus = @(2, 32773) },
            { param($p) $p.ComputerSystem.OperationalStatus = @() },
            { param($p) $p.ComputerSystem.ProcessID = 45 },
            { param($p) $p.Workers[0].CommandLine = 'vmwp.exe '+$p.SelectedOwnerId.ToString('D') },
            { param($p) $p.Workers[0].CommandLine = $null },
            { param($p) $p.Workers[0].ProcessId = 0 },
            { param($p) $p.Workers[0].Name = 'other.exe' }
        )) {
            $parameters = New-TestRegistrationObservation
            & $change $parameters
            (Test-RejectedRegistration $parameters) | Should Be $true
        }
    }

    It 'distinguishes a provider-returned null from an omitted or unread field' {
        foreach ($field in 'Name','ProcessID','OperationalStatus','RequestedState','EnabledState','TransitioningToState') {
            $parameters = New-TestRegistrationObservation
            $parameters.ComputerSystem.PSObject.Properties.Remove($field)
            (Test-RejectedRegistration $parameters) | Should Be $true
        }
        $parameters = New-TestRegistrationObservation
        $parameters.Workers = $null
        (Test-RejectedRegistration $parameters) | Should Be $true
    }
}
