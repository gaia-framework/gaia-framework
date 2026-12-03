#Requires -Version 7.5
# The enrolled maintenance caller must hold its independently selected inputs and both
# original VM guards through ReadCurrent and any subsequent separately authorized action.
# ReadCurrent measures both stopped writers, the empty helper slot and the retained file.
function Assert-WindowsStoppedHelperReleaseObservation {
    [CmdletBinding()]
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Selection,
          [Parameter(Mandatory)][System.Collections.IDictionary]$RecordBytes,
          [Parameter(Mandatory)][scriptblock]$ReadCurrent)

    Set-StrictMode -Version Latest
    function Equal($actual,$expected,[string]$field) {
        if (-not [object]::Equals($actual,$expected)) { throw "Stopped-helper evidence mismatch ($field)" }
    }
    function HashBytes([byte[]]$bytes) { [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant() }
    function Utc([string]$stamp) {
        if ($stamp -cnotmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(Z|\+00:00)$') { throw 'UTC observation time required' }
        [DateTimeOffset]::Parse($stamp,[Globalization.CultureInfo]::InvariantCulture)
    }
    $records=@{}
    $encoding=[Text.UTF8Encoding]::new($false,$true)
    foreach ($role in 'entered','providerReturned','unknown','releaseExit','observation','observerExit') {
        $bytes=$RecordBytes[$role]
        if ($bytes -isnot [byte[]] -or $bytes.Length -eq 0 -or $bytes.Length -gt 65536) { throw "Bounded original bytes required for $role" }
        Equal (HashBytes $bytes) $Selection.recordSha256[$role] $role
        $records[$role]=ConvertFrom-Json -InputObject $encoding.GetString($bytes) -AsHashtable -DateKind String
    }
    $entered=$records.entered
    $scope=$entered.selection
    $returned=$records.providerReturned
    $unknown=$records.unknown
    $exit=$records.releaseExit
    $report=$records.observation
    $observer=$records.observerExit
    $selectionDigest=$Selection.releaseSelectionSha256
    # The writer serializes the selected object as canonical JSON plus one LF.
    # Hash the original embedded JSON text without round-tripping dates or numbers.
    $doc=[Text.Json.JsonDocument]::Parse($encoding.GetString($RecordBytes.entered))
    try { Equal (HashBytes $encoding.GetBytes($doc.RootElement.GetProperty('selection').GetRawText()+[char]10)) $selectionDigest 'embedded selection' }
    finally { $doc.Dispose() }
    foreach ($record in $entered,$returned,$unknown) { Equal $record.selectionSha256 $selectionDigest 'release attempt' }
    Equal $scope.purpose 'gaia-windows-stopped-helper-target-release-v1' 'selected action'
    Equal $scope.allowed 'remove-this-stopped-helper-slot-and-preserve-its-original-disk' 'release authority'
    Equal $scope.slot 'SCSI0:1' 'slot'
    Equal $scope.startupAuthorized $false 'original startup permission'
    Equal $scope.stagePublished $false 'original publication'
    foreach ($key in 'stageOperationId','receiverId','originalVmId','helperVmId','attachmentId') { Equal $scope[$key] $Selection[$key] $key }
    Equal $scope.controllerSha256 $Selection.releaseSourceSha256 'release issuer'
    Equal $returned.attachmentId $scope.attachmentId 'provider slot'
    Equal $unknown.disposition 'unknown' 'historical disposition'
    Equal $unknown.replayAuthorized $false 'replay'
    Equal $entered.pid $exit.pid 'release PID'
    Equal $entered.birth $exit.birth 'release process birth'
    Equal $exit.exitCode ([long]1) 'original failed exit'
    $releaseEnd=Utc $exit.exitTime
    if ((Utc $entered.observedAt) -gt (Utc $returned.observedAt) -or (Utc $returned.observedAt) -gt (Utc $unknown.observedAt) -or
        (Utc $unknown.observedAt) -gt $releaseEnd) { throw 'Release history out of order' }

    Equal $report.purpose 'gaia-stopped-helper-release-physical-comparison-v1' 'comparison'
    Equal $report.originalSelectionSha256 $selectionDigest 'comparison attempt'
    Equal $report.originalReleasePid $exit.pid 'comparison release PID'
    Equal $report.originalReleaseBirth $exit.birth 'comparison release birth'
    Equal $report.originalReleaseExitTime $exit.exitTime 'comparison release exit time'
    Equal $report.originalReleaseExitCode $exit.exitCode 'comparison release exit'
    Equal $report.originalStageExitCode ([long]1) 'interrupted stage'
    Equal $report.originalDisposition $unknown.disposition 'comparison disposition'
    foreach ($key in 'observationOnly','slotAbsent','bothStoppedWritersChecked','originalGuardsHeld','originalProviderReturned','wholeSelectedFileHashed','fileIdMatches','creationFileTimeMatches','fileBytesMatch','sha256Matches') { Equal $report[$key] $true $key }
    foreach ($key in 'replayAuthorized','publicationAuthorized','admissionGranted','currentMatchesOriginalSuccessPredicate','originalOwnerAccessMatches','privateOwnerAccessMatches') { Equal $report[$key] $false $key }
    foreach ($key in 'helperVmId','originalVmId','path') { Equal $report[$key] $scope[$key] $key }
    foreach ($pair in @(@('FileId','fileId'),@('CreationFileTime','creationFileTime'),@('FileBytes','fileBytes'),@('Sha256','fileSha256'))) {
        Equal $report['expected'+$pair[0]] $scope[$pair[1]] $pair[1]
        Equal $report['observed'+$pair[0]] $scope[$pair[1]] $pair[1]
    }

    Equal $observer.exitCode ([long]0) 'comparison process exit'
    Equal $observer.observerSourceSha256 $Selection.observerSourceSha256 'comparison source'
    Equal $observer.observationSha256 $Selection.recordSha256.observation 'comparison stdout'
    if ($observer.Contains('stderrSha256')) { Equal $observer.stderrSha256 (HashBytes ([byte[]]@())) 'comparison stderr' }
    if ($observer.pid -isnot [long] -or $observer.pid -le 0 -or $observer.birth -cnotmatch '^[1-9][0-9]{15,17}$') { throw 'Original comparison process identity required' }
    $observerBirth=[DateTimeOffset]::new([DateTime]::FromFileTimeUtc([long]$observer.birth))
    $observerEnd=Utc $observer.exitTime
    $sample=Utc $report.observedAt
    if ($observerBirth -lt $releaseEnd -or $sample -lt $observerBirth -or $sample -gt $observerEnd -or $observerEnd -gt [DateTimeOffset]::UtcNow) { throw 'Independent comparison chronology differs' }

    $operator=$Selection.operatorSid
    $provider=$Selection.providerSid
    if ($operator -cnotmatch '^S-1-5-21-(?:[0-9]+-){3}[0-9]+$' -or $provider -cnotmatch '^S-1-15-3-1024-(?:[0-9]+-){7}[0-9]+$') { throw 'Enrolled operator and provider identities required' }
    $guid=[guid]::ParseExact($scope.helperVmId,'D')
    $helperSid='S-1-5-83-1-'+((0,4,8,12 | ForEach-Object { [BitConverter]::ToUInt32($guid.ToByteArray(),$_) }) -join '-')
    Equal $report.expectedOriginalOwnerAccessSddl $scope.ownerAccessSddl 'selected original descriptor'
    Equal $report.expectedPrivateOwnerAccessSddl "O:$($operator)D:P(A;;FA;;;SY)(A;;FA;;;$operator)" 'original private alternative'
    Equal $report.observedOwnerAccessSddl $Selection.postOwnerAccessSddl 'independently selected post-detach descriptor'
    $before=[Security.AccessControl.RawSecurityDescriptor]::new($scope.ownerAccessSddl)
    Equal $before.Owner.Value $operator 'file owner'
    if (-not ($before.ControlFlags -band [Security.AccessControl.ControlFlags]::DiscretionaryAclProtected) -or $before.DiscretionaryAcl.Count -ne 4) { throw 'Explicit protected four-ACE pre-detach DACL required' }
    $masks=@{$operator=0x1f01ff;'S-1-5-18'=0x1f01ff;$provider=0x12019f;$helperSid=0x12019f}
    $removedIndex=-1
    for ($i=0;$i -lt 4;$i++) {
        $ace=$before.DiscretionaryAcl[$i]
        if ($ace -isnot [Security.AccessControl.CommonAce] -or $ace.IsCallback -or $ace.AceType -ne 'AccessAllowed' -or $ace.AceFlags -ne 'None') { throw 'Unexpected ACE type or flags' }
        $sid=$ace.SecurityIdentifier.Value
        if (-not $masks.ContainsKey($sid) -or $masks[$sid] -ne $ace.AccessMask) { throw 'Unexpected principal, duplicate ACE or access mask' }
        $masks.Remove($sid)
        if ($sid -ceq $helperSid) { $removedIndex=$i }
    }
    if ($removedIndex -lt 0 -or $masks.Count) { throw 'Selected helper access missing' }
    $before.DiscretionaryAcl.RemoveAce($removedIndex)
    Equal $before.GetSddlForm([Security.AccessControl.AccessControlSections]'Owner,Access') $Selection.postOwnerAccessSddl 'ordered descriptor after removing only the helper ACE'

    $start=[DateTimeOffset]::UtcNow
    $current=& $ReadCurrent
    $end=[DateTimeOffset]::UtcNow
    $now=Utc $current.observedAt
    if ($now -lt $start -or $now -gt $end) { throw 'Current measurement must be taken inside the held-guard callback' }
    if ($scope.vmControlFileIds.Count -ne 2 -or $current.guardFileIds.Count -ne 2 -or $scope.vmControlFileIds[0] -ceq $scope.vmControlFileIds[1]) { throw 'Two distinct original guard identities required' }
    for ($i=0;$i -lt 2;$i++) { Equal $current.guardFileIds[$i] $scope.vmControlFileIds[$i] 'current guard identity' }
    foreach ($key in 'slotAbsent','originalGuardsHeld','bothStoppedWritersChecked') { Equal $current[$key] $true $key }
    foreach ($key in 'originalVmId','helperVmId','path','fileId','creationFileTime','fileBytes') { Equal $current[$key] $scope[$key] $key }
    Equal $current.sha256 $scope.fileSha256 'current whole file'
    Equal $current.ownerAccessSddl $Selection.postOwnerAccessSddl 'current ordered descriptor'
    [ordered]@{stageOperationId=$scope.stageOperationId;receiverId=$scope.receiverId;releaseSelectionSha256=$selectionDigest;
        observationSha256=$observer.observationSha256;observerExitSha256=$Selection.recordSha256.observerExit;retainedFileId=$scope.fileId;
        retainedFileSha256=$scope.fileSha256;ownerAccessSddl=$current.ownerAccessSddl;originalDisposition='unknown';originalSuccessPredicate=$false;slotAbsent=$true}
}
