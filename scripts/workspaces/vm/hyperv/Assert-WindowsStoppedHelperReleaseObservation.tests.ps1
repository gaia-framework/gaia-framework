#Requires -Version 7.5
. (Join-Path $PSScriptRoot 'Assert-WindowsStoppedHelperReleaseObservation.ps1')

function TestRecordBytes($value) { ,([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $value -Compress -Depth 12)+[char]10)) }

function TestRecordHash([byte[]]$raw) { [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($raw)).ToLowerInvariant() }

# The test's held-state callback supplies no authority or fixture data outside these unit cases.
function New-ReleaseCase([scriptblock]$Change) {
    $op='S-1-5-21-100-200-300-1001'
    $provider='S-1-15-3-1024-1-2-3-4-5-6-7-8'
    $helper='00000001-0000-0000-0000-000000000000'
    $helperSid='S-1-5-83-1-1-0-0-0'
    $pre="O:$($op)D:PAI(A;;0x12019f;;;$provider)(A;;0x12019f;;;$helperSid)(A;;FA;;;SY)(A;;FA;;;$op)"
    $post=$pre.Replace("(A;;0x12019f;;;$helperSid)",'')
    $scope=[ordered]@{purpose='gaia-windows-stopped-helper-target-release-v1';allowed='remove-this-stopped-helper-slot-and-preserve-its-original-disk';
        slot='SCSI0:1';stageOperationId='00000002-0000-0000-0000-000000000000';receiverId='00000003-0000-0000-0000-000000000000';
        originalVmId='00000004-0000-0000-0000-000000000000';helperVmId=$helper;attachmentId='helper-slot-01';controllerSha256='a'*64;
        fileId='1:20';path='D:\test\retained.vhdx';creationFileTime='123';fileBytes='1048576';fileSha256='c'*64;ownerAccessSddl=$pre;
        vmControlFileIds=@('1:10','1:11');startupAuthorized=$false;stagePublished=$false}
    $digest=TestRecordHash (TestRecordBytes $scope)
    $selection=@{releaseSelectionSha256=$digest;releaseSourceSha256=$scope.controllerSha256;observerSourceSha256='b'*64;
        providerSid=$provider;operatorSid=$op;postOwnerAccessSddl=$post;recordSha256=@{}}
    foreach($k in 'stageOperationId','receiverId','originalVmId','helperVmId','attachmentId'){$selection[$k]=$scope[$k]}
    $entered=@{selection=$scope;selectionSha256=$digest;pid=11;birth='133800000000000000';observedAt='2025-01-01T00:00:01Z'}
    $returned=@{selectionSha256=$digest;attachmentId=$scope.attachmentId;observedAt='2025-01-01T00:00:02Z'}
    $unknown=@{selectionSha256=$digest;replayAuthorized=$false;disposition='unknown';observedAt='2025-01-01T00:00:03Z'}
    $exit=@{pid=11;birth=$entered.birth;exitCode=1;exitTime='2025-01-01T00:00:04Z'}
    $report=@{purpose='gaia-stopped-helper-release-physical-comparison-v1';originalSelectionSha256=$digest;originalReleasePid=11;originalReleaseBirth=$exit.birth;
        originalDisposition='unknown';originalReleaseExitCode=1;originalStageExitCode=1;originalReleaseExitTime=$exit.exitTime;observedAt='2025-01-01T00:00:06Z';
        helperVmId=$helper;originalVmId=$scope.originalVmId;path=$scope.path;expectedOriginalOwnerAccessSddl=$pre;observedOwnerAccessSddl=$post;
        expectedPrivateOwnerAccessSddl="O:$($op)D:P(A;;FA;;;SY)(A;;FA;;;$op)"}
    foreach($k in 'observationOnly','slotAbsent','bothStoppedWritersChecked','originalGuardsHeld','originalProviderReturned','wholeSelectedFileHashed','fileIdMatches','creationFileTimeMatches','fileBytesMatch','sha256Matches'){$report[$k]=$true}
    foreach($k in 'replayAuthorized','publicationAuthorized','admissionGranted','currentMatchesOriginalSuccessPredicate','originalOwnerAccessMatches','privateOwnerAccessMatches'){$report[$k]=$false}
    foreach($pair in @(@('FileId','fileId'),@('CreationFileTime','creationFileTime'),@('FileBytes','fileBytes'),@('Sha256','fileSha256'))){foreach($prefix in 'expected','observed'){$report[$prefix+$pair[0]]=$scope[$pair[1]]}}
    $observer=@{pid=12;birth=[string]([datetimeoffset]'2025-01-01T00:00:05Z').ToFileTime();exitCode=0;exitTime='2025-01-01T00:00:07Z';observerSourceSha256=$selection.observerSourceSha256}
    $live=@{guardFileIds=$scope.vmControlFileIds;slotAbsent=$true;originalGuardsHeld=$true;bothStoppedWritersChecked=$true;
        sha256=$scope.fileSha256;ownerAccessSddl=$post}
    foreach($k in 'originalVmId','helperVmId','path','fileId','creationFileTime','fileBytes'){$live[$k]=$scope[$k]}
    $changes=@{selection=$selection;report=$report;live=$live;returned=$returned;observer=$observer}
    if($Change){& $Change $changes}
    $observer.observationSha256=TestRecordHash (TestRecordBytes $report)
    $raw=@{}
    $all=@{entered=$entered;providerReturned=$returned;unknown=$unknown;releaseExit=$exit;observation=$report;observerExit=$observer}
    foreach($k in $all.Keys){$raw[$k]=TestRecordBytes $all[$k];$selection.recordSha256[$k]=TestRecordHash $raw[$k]}
    $reader={if(-not $live.ContainsKey('observedAt')){$live.observedAt=[DateTimeOffset]::UtcNow.ToString('o')};$live}.GetNewClosure()
    @{Selection=$selection;RecordBytes=$raw;ReadCurrent=$reader}
}

Describe 'Independently observed stopped helper release' {
    It 'accepts exactly the helper ACE removal and preserves the original failure' {
        $params=New-ReleaseCase
        $result=Assert-WindowsStoppedHelperReleaseObservation @params
        $result.slotAbsent | Should Be $true
        $result.originalSuccessPredicate | Should Be $false
        $result.originalDisposition | Should Be 'unknown'
    }
    It 'rejects changed provider, mask, inheritance flags, owner, surviving order or another ACE even when the report and current cut agree' {
        foreach($bad in 'provider','mask','flags','owner','order','extra') {
            $params=New-ReleaseCase {param($x)
                $acl=$x.selection.postOwnerAccessSddl
                $p=$x.selection.providerSid
                $wrong=switch($bad) {
                    'provider' {$acl.Replace($p,'S-1-5-83-0')}
                    'mask' {$acl.Replace('0x12019f','0x1201ff')}
                    'flags' {$acl.Replace('(A;;0x','(A;OI;0x')}
                    'owner' {$acl.Replace('O:'+$x.selection.operatorSid,'O:SY')}
                    'order' {$acl.Replace("(A;;0x12019f;;;$p)(A;;FA;;;SY)","(A;;FA;;;SY)(A;;0x12019f;;;$p)")}
                    'extra' {$acl+'(A;;FR;;;WD)'}
                }
                $x.selection.postOwnerAccessSddl=$wrong;$x.report.observedOwnerAccessSddl=$wrong;$x.live.ownerAccessSddl=$wrong
            }
            $refused=$false;try{$null=Assert-WindowsStoppedHelperReleaseObservation @params}catch{$refused=$true}; $refused | Should Be $true
        }
    }
    It 'rejects stale and cross-attempt input, unfinished observation, file change, or loss of either guard' {
        foreach($bad in 'stale','attempt','exit','birth','source','file','guard','slot') {
            $params=New-ReleaseCase {param($x)
                switch($bad){
                    stale {$x.live.observedAt='2025-01-01T00:00:06Z'}
                    attempt {$x.returned.selectionSha256='0'*64}
                    exit {$x.observer.exitCode=1}
                    birth {$x.observer.birth=[string]([datetimeoffset]'2025-01-01T00:00:08Z').ToFileTime()}
                    source {$x.observer.observerSourceSha256='0'*64}
                    file {$x.live.sha256='0'*64}
                    guard {$x.live.guardFileIds=@('1:10','1:12')}
                    slot {$x.live.slotAbsent=$false}
                }
            }
            $refused=$false;try{$null=Assert-WindowsStoppedHelperReleaseObservation @params}catch{$refused=$true}; $refused | Should Be $true
        }
    }
}
