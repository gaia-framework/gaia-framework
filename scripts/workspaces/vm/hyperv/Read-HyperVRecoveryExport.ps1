#Requires -Version 5.1
[CmdletBinding()]
param([switch]$Run)

# Fixed authenticated read-only producer. No source VM lookup, mutation, path argument,
# SSH invocation, import/restore, key payload or application credential is accepted.
$script:HyperVExportReaderOwner=$null
function Assert-HyperVExportReader([bool]$Condition){if(-not $Condition){throw 'Original protected physical export read refused'}}

function New-HyperVExportReaderOwner {
    Assert-HyperVExportReader ($null -eq $script:HyperVExportReaderOwner)
    $owner=[pscustomobject]@{Input=$null;Output=$null;Identity=$null;Principal=$null;MainFile=$null;SelfFile=$null;MainBytes=$null;MainBlock=$null;
        MainMetadata=$null;SelfMetadata=$null;MetadataOwner=$null;Topology=$null;InventoryFile=$null;InventoryInfo=$null;
        Inventory=$null;Request=$null;PayloadHandle=$null;PayloadStream=$null;PayloadInfo=$null;Hash=$null;Buffer=$null;
        ErrorRecord=$null;DiagnosticError=$null;Completed=$false}
    $script:HyperVExportReaderOwner=$owner
    return $owner
}

function Open-HyperVExportReaderController($Owner) {
    $root='C:\ProgramData\GAIA\Recovery';$path=Join-Path $root 'Protect-HyperVRecoveryDeployment.ps1'
    # Bootstrap only fixed protected source. This original read-sharing handle denies source
    # writes/deletion before the exact held bytes are loaded; no module search or path fallback.
    $Owner.Identity=[Security.Principal.WindowsIdentity]::GetCurrent();$identity=$Owner.Identity
    $Owner.Principal=[Security.Principal.WindowsPrincipal]::new($identity);$principal=$Owner.Principal
    Assert-HyperVExportReader ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))
    foreach($name in @($root,$path)){
        $item=Get-Item -LiteralPath $name -Force -ErrorAction Stop
        Assert-HyperVExportReader (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0)
        $security=Get-Acl -LiteralPath $name -ErrorAction Stop
        $allowed=@('S-1-5-18','S-1-5-32-544',$identity.User.Value)
        Assert-HyperVExportReader ($allowed -contains $security.GetOwner([Security.Principal.SecurityIdentifier]).Value)
        $write=[Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor
            [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership
        $rules=@($security.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
        Assert-HyperVExportReader ($rules.Count -gt 0) # A null DACL is an unrestricted grant, not protection.
        foreach($rule in $rules){
            if($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $write) -ne 0){Assert-HyperVExportReader ($allowed -contains $rule.IdentityReference.Value)}
        }
    }
    $Owner.MainFile=[IO.File]::Open($path,'Open','Read','Read')
    Assert-HyperVExportReader ($Owner.MainFile.Length -gt 0 -and $Owner.MainFile.Length -le 262144)
    $bytes=[byte[]]::new([int]$Owner.MainFile.Length);$offset=0
    while($offset -lt $bytes.Length){$read=$Owner.MainFile.Read($bytes,$offset,$bytes.Length-$offset);Assert-HyperVExportReader ($read -gt 0);$offset+=$read}
    $Owner.MainBytes=$bytes;$Owner.MainBlock=[ScriptBlock]::Create([Text.UTF8Encoding]::new($false,$true).GetString($bytes))
}

# DATA-only mode check after the same protected strict producer topology reader.
# It never mints native/file custody and accepts no future topology versions.
function Assert-HyperVExportReaderMode($Topology,[string]$PrincipalSid) {
    Assert-HyperVExportReader ($Topology.principalSid -ceq $PrincipalSid -and
        ($Topology.version -eq 2 -or ($Topology.version -eq 3 -and
            $Topology.profile -ceq 'gaia-current-execution-source-capture-v1')))
    if($Topology.version -eq 3){Assert-HyperVExecutionCaptureTopology $Topology}
}

function Open-HyperVExportReaderMetadata($Owner) {
    $root='C:\ProgramData\GAIA\Recovery';$path=Join-Path $root 'Protect-HyperVRecoveryDeployment.ps1';$identity=$Owner.Identity
    Initialize-HyperVRecoveryMetadata
    $Owner.MetadataOwner=[pscustomobject]@{PrincipalSid=$identity.User.Value;Handles=[Collections.Generic.List[object]]::new();PendingHandle=$null;
        TopologyFile=$null;TopologyMetadata=$null;TopologySha256=$null;TopologyTemplateSha256=$null}
    $Owner.MainMetadata=Get-HyperVRecoveryMetadata $Owner.MetadataOwner $path
    $self=Join-Path $root 'Read-HyperVRecoveryExport.ps1'
    Assert-HyperVRecoveryProtectedPath $self $identity.User.Value
    $Owner.SelfFile=[IO.File]::Open($self,'Open','Read','Read')
    $Owner.SelfMetadata=Get-HyperVRecoveryMetadata $Owner.MetadataOwner $self
    $Owner.Topology=Read-HyperVRecoveryTopology $Owner.MetadataOwner
    Assert-HyperVExportReaderMode $Owner.Topology $identity.User.Value
}

function Read-HyperVExportReaderRequest($Owner) {
    $line=Read-HyperVRecoveryLine
    Assert-HyperVExportReader ($line.Length -le 4096 -and $Owner.Input.Read() -eq -1)
    $value=$line|ConvertFrom-Json -ErrorAction Stop
    $fields=@('version','selectionSha256','exportReference','exportEffectSha256','inventorySha256','ordinal','readerScriptSha256')
    Assert-HyperVRecoveryFields $value $fields
    $keys=@([regex]::Matches($line,'"(?<key>[^"\\]*)"\s*:')|ForEach-Object {$_.Groups['key'].Value})
    Assert-HyperVExportReader ($keys.Count -eq $fields.Count)
    foreach($field in $fields){Assert-HyperVExportReader (@($keys|Where-Object {$_ -ceq $field}).Count -eq 1)}
    Assert-HyperVExportReader ($value.version -is [int] -and $value.version -eq 1 -and $value.ordinal -is [int] -and $value.ordinal -ge 0 -and $value.ordinal -lt 256)
    foreach($field in @('selectionSha256','exportEffectSha256','inventorySha256','readerScriptSha256')){Assert-HyperVRecoveryDigest $value.$field}
    Assert-HyperVExportReader ($value.selectionSha256 -ceq $Owner.Topology.selectionSha256 -and
        $value.exportReference -is [string] -and $value.exportReference -ceq $Owner.Topology.capture.exportReference -and
        $value.readerScriptSha256 -ceq $Owner.Topology.capture.readerScriptSha256)
    $selfSha=Get-HyperVRecoverySha (Read-HyperVRecoveryHeldBytes $Owner.SelfFile 262144)
    Assert-HyperVExportReader ($selfSha -ceq $value.readerScriptSha256)
    return $value
}

function Assert-HyperVExportReaderInfo($Before,$After) {
    Assert-HyperVExportReader ($Before.Links -eq 1 -and $After.Links -eq 1 -and ($After.Attributes -band 0x410) -eq 0)
    foreach($name in @('Volume','FileHigh','FileLow','CreationHigh','CreationLow','WriteHigh','WriteLow','SizeHigh','SizeLow')){
        Assert-HyperVExportReader ($Before.$name -eq $After.$name)
    }
}

function Assert-HyperVExportReaderTopology($Owner) {
    # Recompute from THIS reader's SAME held raw file; inventory/H DATA is never enough.
    Assert-HyperVRecoveryMetadata $Owner.MetadataOwner $Owner.MetadataOwner.TopologyMetadata -Frozen
    $raw=Read-HyperVRecoveryHeldBytes $Owner.MetadataOwner.TopologyFile 262144
    $full=Get-HyperVRecoverySha $raw;$template=Get-HyperVRecoveryTopologyTemplateSha256 $raw
    $selected=[Text.UTF8Encoding]::new($false,$true).GetString($raw)|ConvertFrom-Json -ErrorAction Stop
    Assert-HyperVExportReader ($full -ceq $Owner.MetadataOwner.TopologySha256 -and
        $template -ceq $Owner.MetadataOwner.TopologyTemplateSha256 -and $selected.selectionSha256 -ceq $Owner.Topology.selectionSha256)
    if($null -ne $Owner.Request){Assert-HyperVExportReader ($selected.selectionSha256 -ceq $Owner.Request.selectionSha256)}
    if($null -ne $Owner.Inventory){Assert-HyperVExportReader ($full -ceq $Owner.Inventory.topologySha256 -and
        $template -ceq $Owner.Inventory.topologyTemplateSha256 -and $selected.selectionSha256 -ceq $Owner.Inventory.selectionSha256)}
}

function Read-HyperVExportReaderInventory($Owner) {
    $request=$Owner.Request;$directory=Join-Path $Owner.Topology.capture.exportParent $request.exportReference
    Assert-HyperVRecoveryProtectedPath $directory $Owner.Topology.principalSid
    $path=Join-Path $directory 'inventory.json'
    # The original controller retains its synced writer with FileShare.Read. ReadWrite sharing
    # permits that SAME existing writer, whose own share still excludes every future writer.
    # Transport/source rechecks and the fixed digest/identity checks never adopt another owner.
    $Owner.InventoryFile=[IO.File]::Open($path,'Open','Read','ReadWrite')
    Assert-HyperVRecoveryExportSecurity $Owner.InventoryFile $Owner.Topology.principalSid
    $Owner.InventoryInfo=[GaiaHyperVRecoveryMetadata]::Read($Owner.InventoryFile.SafeFileHandle)
    Assert-HyperVExportReaderInfo $Owner.InventoryInfo $Owner.InventoryInfo
    $bytes=Read-HyperVRecoveryHeldBytes $Owner.InventoryFile 524288
    $value=[Text.UTF8Encoding]::new($false,$true).GetString($bytes)|ConvertFrom-Json -ErrorAction Stop
    Assert-HyperVRecoveryFields $value @('version','selectionSha256','exportReference','bindingSha256','exportEffectSha256','readerScriptSha256',
        'controllerScriptSha256','topologySha256','topologyTemplateSha256','hostUuid','principalSid','capturedAt','inventorySha256','rows')
    Assert-HyperVExportReader ($value.version -is [int] -and $value.version -eq 1 -and $value.selectionSha256 -ceq $request.selectionSha256 -and
        $value.exportReference -ceq $request.exportReference -and $value.exportEffectSha256 -ceq $request.exportEffectSha256 -and
        $value.readerScriptSha256 -ceq $request.readerScriptSha256 -and $value.inventorySha256 -ceq $request.inventorySha256 -and
        $value.controllerScriptSha256 -ceq (Get-HyperVRecoverySha $Owner.MainBytes) -and $value.topologySha256 -ceq $Owner.MetadataOwner.TopologySha256 -and
        $value.topologyTemplateSha256 -ceq $Owner.MetadataOwner.TopologyTemplateSha256 -and $value.hostUuid -ceq $Owner.Topology.hostUuid -and $value.principalSid -ceq $Owner.Topology.principalSid)
    Assert-HyperVExportReader ($value.rows -is [array] -and $value.rows.Count -gt 0 -and $value.rows.Count -le 256 -and $request.ordinal -lt $value.rows.Count)
    $Owner.Inventory=$value;Assert-HyperVExportReaderTopology $Owner
    return $directory
}

function Get-HyperVExportReaderSelectedFile($Owner) {
    $hash=[Security.Cryptography.SHA256]::Create();$selected=$null
    try{
        for($index=0;$index -lt $Owner.Inventory.rows.Count;$index++){
            $encoded=$Owner.Inventory.rows[$index]
            Assert-HyperVExportReader ($encoded -is [string] -and $encoded -cmatch '^[A-Za-z0-9+/]*={0,2}$' -and
                [Text.Encoding]::UTF8.GetByteCount('"'+$encoded+'",') -le 1792)
            $bytes=[Convert]::FromBase64String($encoded)
            Assert-HyperVExportReader ([Convert]::ToBase64String($bytes) -ceq $encoded)
            $length=[BitConverter]::GetBytes([uint32]$bytes.Length);if([BitConverter]::IsLittleEndian){[Array]::Reverse($length)}
            [void]$hash.TransformBlock($length,0,4,$length,0);[void]$hash.TransformBlock($bytes,0,$bytes.Length,$bytes,0)
            if($index -eq $Owner.Request.ordinal){$selected=[Text.UTF8Encoding]::new($false,$true).GetString($bytes)|ConvertFrom-Json -ErrorAction Stop}
        }
        [void]$hash.TransformFinalBlock([byte[]]::new(0),0,0)
        Assert-HyperVExportReader (([BitConverter]::ToString($hash.Hash)).Replace('-','').ToLowerInvariant() -ceq $Owner.Request.inventorySha256)
    }finally{$hash.Dispose()}
    Assert-HyperVRecoveryFields $selected @('file','originalVm','originalDisk','components')
    $file=$selected.file
    Assert-HyperVRecoveryFields $file @('ordinal','relativeName','sourceVmId','kind','sourceDiskFileId','bytes','sha256','nativeFileIdentity')
    Assert-HyperVExportReader ($file.ordinal -is [int] -and $file.ordinal -eq $Owner.Request.ordinal -and
        ($file.bytes -is [int] -or $file.bytes -is [long]) -and $file.bytes -gt 0 -and $file.bytes -le 1099511627776)
    Assert-HyperVRecoveryDigest $file.sha256
    Assert-HyperVRecoveryFields $file.nativeFileIdentity @('volume','fileId','created')
    Assert-HyperVExportReader ($file.nativeFileIdentity.volume -is [string] -and $file.nativeFileIdentity.volume -cmatch '^[a-f0-9]{8}$' -and
        $file.nativeFileIdentity.fileId -is [string] -and $file.nativeFileIdentity.fileId -cmatch '^[a-f0-9]{16}$' -and
        $file.nativeFileIdentity.created -is [string] -and $file.nativeFileIdentity.created -cmatch '^[a-f0-9]{16}$')
    Assert-HyperVExportReader ($file.relativeName -is [string] -and $file.relativeName.Length -gt 0 -and $file.relativeName.Length -le 1024 -and
        -not $file.relativeName.StartsWith('/') -and -not $file.relativeName.Contains('\') -and -not $file.relativeName.Contains(':'))
    foreach($part in $file.relativeName.Split('/')){Assert-HyperVExportReader ($part.Length -gt 0 -and $part -cne '.' -and $part -cne '..')}
    return $file
}

function Write-HyperVExportReaderFrame($Owner,$File) {
    $request=$Owner.Request
    $header=[ordered]@{version=1;selectionSha256=$request.selectionSha256;exportEffectSha256=$request.exportEffectSha256;
        inventorySha256=$request.inventorySha256;ordinal=$File.ordinal;bytes=([long]$File.bytes).ToString();sha256=$File.sha256;nativeFileIdentity=$File.nativeFileIdentity}
    $bytes=ConvertTo-HyperVRecoveryBytes $header;Assert-HyperVExportReader ($bytes.Length -gt 0 -and $bytes.Length -le 16384)
    $length=[BitConverter]::GetBytes([uint32]$bytes.Length);if([BitConverter]::IsLittleEndian){[Array]::Reverse($length)}
    $magic=[Text.Encoding]::ASCII.GetBytes('GAIAHVE1')
    $Owner.Output.Write($magic,0,$magic.Length);$Owner.Output.Write($length,0,4);$Owner.Output.Write($bytes,0,$bytes.Length)
    $Owner.Hash=[Security.Cryptography.SHA256]::Create();$Owner.Buffer=[byte[]]::new(65536);$count=0L
    while($true){
        $read=$Owner.PayloadStream.Read($Owner.Buffer,0,$Owner.Buffer.Length);if($read -eq 0){break}
        $count+=$read;Assert-HyperVExportReader ($count -le [long]$File.bytes)
        [void]$Owner.Hash.TransformBlock($Owner.Buffer,0,$read,$Owner.Buffer,0)
        $Owner.Output.Write($Owner.Buffer,0,$read)
    }
    [void]$Owner.Hash.TransformFinalBlock([byte[]]::new(0),0,0)
    Assert-HyperVExportReader ($count -eq [long]$File.bytes -and
        ([BitConverter]::ToString($Owner.Hash.Hash)).Replace('-','').ToLowerInvariant() -ceq $File.sha256)
    Assert-HyperVExportReaderInfo $Owner.PayloadInfo ([GaiaHyperVRecoveryMetadata]::Read($Owner.PayloadHandle))
    Assert-HyperVExportReaderInfo $Owner.InventoryInfo ([GaiaHyperVRecoveryMetadata]::Read($Owner.InventoryFile.SafeFileHandle))
    Assert-HyperVRecoveryMetadata $Owner.MetadataOwner $Owner.MainMetadata -Frozen
    Assert-HyperVRecoveryMetadata $Owner.MetadataOwner $Owner.SelfMetadata -Frozen
    Assert-HyperVRecoveryMetadata $Owner.MetadataOwner $Owner.MetadataOwner.TopologyMetadata -Frozen
    Assert-HyperVExportReaderTopology $Owner
    $Owner.Output.Flush()
}

function Invoke-HyperVExportReader {
    $owner=New-HyperVExportReaderOwner
    try{
        $owner.Input=[Console]::In;$owner.Output=[Console]::OpenStandardOutput()
        Open-HyperVExportReaderController $owner
        # Load in THIS invocation scope; its called helpers share this actual parent scope.
        $controller=$owner.MainBlock;. $controller # Inert dot-source/default guard, no provider entry.
        Open-HyperVExportReaderMetadata $owner
        $owner.Request=Read-HyperVExportReaderRequest $owner
        $directory=Read-HyperVExportReaderInventory $owner;$file=Get-HyperVExportReaderSelectedFile $owner
        $path=Join-Path $directory $file.relativeName.Replace('/','\')
        Assert-HyperVExportReader ($path.StartsWith($directory+'\',[StringComparison]::OrdinalIgnoreCase))
        $owner.PayloadHandle=[GaiaHyperVRecoveryMetadata]::OpenPayloadRead($path)
        $owner.PayloadStream=[IO.FileStream]::new($owner.PayloadHandle,[IO.FileAccess]::Read,65536,$false)
        Assert-HyperVRecoveryExportSecurity $owner.PayloadStream $owner.Topology.principalSid
        $owner.PayloadInfo=[GaiaHyperVRecoveryMetadata]::Read($owner.PayloadHandle)
        Assert-HyperVExportReaderInfo $owner.PayloadInfo $owner.PayloadInfo
        Assert-HyperVExportReader ($owner.PayloadInfo.Volume.ToString('x8') -ceq $file.nativeFileIdentity.volume -and
            ($owner.PayloadInfo.FileHigh.ToString('x8')+$owner.PayloadInfo.FileLow.ToString('x8')) -ceq $file.nativeFileIdentity.fileId -and
            ($owner.PayloadInfo.CreationHigh.ToString('x8')+$owner.PayloadInfo.CreationLow.ToString('x8')) -ceq $file.nativeFileIdentity.created -and
            $owner.PayloadStream.Length -eq [long]$file.bytes)
        Write-HyperVExportReaderFrame $owner $file
        # Actual synchronous EOF/count/hash/native rechecks and stdout flush precede known closure.
        $owner.PayloadStream.Dispose();$owner.InventoryFile.Dispose();$owner.SelfFile.Dispose();$owner.MainFile.Dispose()
        $owner.MetadataOwner.TopologyFile.Dispose()
        foreach($handle in $owner.MetadataOwner.Handles){$handle.Dispose()}
        $owner.Hash.Dispose();$owner.Completed=$true
    }catch{
        if($null -eq $owner.ErrorRecord){$owner.ErrorRecord=$_}
        try{[Console]::Error.WriteLine('Physical export read uncertain; retain original owner and permanent holds');[Console]::Error.Flush()}catch{$owner.DiagnosticError=$_}
        # Never retry/reopen/adopt/kill or dispose original streams after uncertainty.
        while($true){try{[Threading.Thread]::Sleep(200)}catch{if($null -eq $owner.DiagnosticError){$owner.DiagnosticError=$_}}}
    }
}
if($Run -and $MyInvocation.InvocationName -ne '.'){Invoke-HyperVExportReader}
