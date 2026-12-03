#Requires -Version 5.1
#Requires -Modules @{ModuleName='Pester';ModuleVersion='5.0.0'}

# Public synthetic DATA and test-owned streams only. No installed recovery root, key,
# Hyper-V provider, VM, SSH, restored application or actual production owner is opened.
BeforeAll {
    . (Join-Path $PSScriptRoot 'Protect-HyperVRecoveryDeployment.ps1')
    . (Join-Path $PSScriptRoot 'Read-HyperVRecoveryExport.ps1')
    function New-ReaderTestRow {
        return [pscustomobject]@{file=[pscustomobject]@{ordinal=0;relativeName='vm/public.vhdx';
            sourceVmId='11111111-1111-4111-8111-111111111111';kind='disk';sourceDiskFileId='0000000000000002';
            bytes=4;sha256=(Get-HyperVRecoverySha ([byte[]]@(0,255,128,1)));
            nativeFileIdentity=[pscustomobject]@{volume='00000001';fileId='0000000000000002';created='0000000000000003'}};
            originalVm=[pscustomobject]@{id='11111111-1111-4111-8111-111111111111';configurationId='PUBLIC_CONFIG';creationTime='2026-10-30T00:00:00.000Z'};
            originalDisk=$null;components=@('machine-data')}
    }
    function New-ReaderTestInventory($Row) {
        $bytes=ConvertTo-HyperVRecoveryBytes $Row
        $length=[BitConverter]::GetBytes([uint32]$bytes.Length);if([BitConverter]::IsLittleEndian){[Array]::Reverse($length)}
        $combined=[byte[]]::new(4+$bytes.Length);[Array]::Copy($length,0,$combined,0,4);[Array]::Copy($bytes,0,$combined,4,$bytes.Length)
        return [pscustomobject]@{Inventory=[pscustomobject]@{rows=@([Convert]::ToBase64String($bytes))};
            Request=[pscustomobject]@{ordinal=0;inventorySha256=(Get-HyperVRecoverySha $combined)}}
    }
}

Describe 'Physical export reader inert entry and strict bound DATA' {
    It 'is inert on dot-source and owns no process provider path or implicit read entry' {
        $script:HyperVExportReaderOwner | Should -BeNullOrEmpty
        $script:HyperVRecoveryEntry | Should -BeNullOrEmpty
    }
    It 'selects only the exact bounded hashed row or refuses <Case>' -ForEach @(
        @{Case='positive'},@{Case='digest'},@{Case='ordinal'},@{Case='boolean-size'},@{Case='fractional-size'},
        @{Case='zero-size'},@{Case='oversize'},@{Case='relative-parent'},@{Case='absolute-name'},
        @{Case='backslash'},@{Case='unknown-field'},@{Case='native-identity'},@{Case='noncanonical-base64'}
    ) {
        param($Case)
        $row=New-ReaderTestRow
        switch -CaseSensitive ($Case){
            'boolean-size'{$row.file.bytes=$true};'fractional-size'{$row.file.bytes=1.5};'zero-size'{$row.file.bytes=0}
            'oversize'{$row.file.bytes=1099511627777L};'relative-parent'{$row.file.relativeName='vm/../private'}
            'absolute-name'{$row.file.relativeName='/private'};'backslash'{$row.file.relativeName='vm\private'}
            'unknown-field'{$row.file|Add-Member NoteProperty anotherPath 'private'};'native-identity'{$row.file.nativeFileIdentity.fileId='copied'}
        }
        $owner=New-ReaderTestInventory $row
        if($Case -ceq 'digest'){$owner.Request.inventorySha256='f'*64}
        if($Case -ceq 'ordinal'){$owner.Request.ordinal=1}
        if($Case -ceq 'noncanonical-base64'){$owner.Inventory.rows[0]+='='}
        if($Case -ceq 'positive'){
            $actual=Get-HyperVExportReaderSelectedFile $owner
            $actual.relativeName|Should -BeExactly 'vm/public.vhdx';$actual.bytes|Should -Be 4
            $actual.sha256|Should -BeExactly $row.file.sha256
        }else{{Get-HyperVExportReaderSelectedFile $owner}|Should -Throw}
    }
    It 'bounds caller request, requires one raw field occurrence and actual input EOF <Case>' -ForEach @(
        @{Case='positive'},@{Case='duplicate'},@{Case='escaped-key'},@{Case='unknown'},@{Case='trailing-input'},@{Case='foreign-selection'}
    ) {
        param($Case)
        $selfBytes=[Text.Encoding]::UTF8.GetBytes('PUBLIC_SYNTHETIC_READER_SOURCE');$sha=Get-HyperVRecoverySha $selfBytes
        $self=[IO.MemoryStream]::new($selfBytes,$false);$prior=[Console]::In
        $value=[ordered]@{version=1;selectionSha256=('a'*64);exportReference='PUBLIC_EXPORT';exportEffectSha256=('b'*64);
            inventorySha256=('c'*64);ordinal=0;readerScriptSha256=$sha}
        $line=$value|Microsoft.PowerShell.Utility\ConvertTo-Json -Compress
        switch -CaseSensitive ($Case){
            'duplicate'{$line=$line.Replace('"version":1','"version":1,"version":1')}
            'escaped-key'{$line=$line.Replace('"version":1','"ver\u0073ion":1')}
            'unknown'{$line=$line.Replace('"version":1','"version":1,"extra":1')}
            'foreign-selection'{$line=$line.Replace(('a'*64),('d'*64))}
        }
        $text=$line+"`n";if($Case -ceq 'trailing-input'){$text+='more'}
        $readerInput=[IO.StringReader]::new($text)
        $owner=[pscustomobject]@{Input=$readerInput;SelfFile=$self;Topology=[pscustomobject]@{selectionSha256=('a'*64);
            capture=[pscustomobject]@{exportReference='PUBLIC_EXPORT';readerScriptSha256=$sha}}}
        try{
            [Console]::SetIn($readerInput)
            if($Case -ceq 'positive'){(Read-HyperVExportReaderRequest $owner).ordinal|Should -Be 0}
            else{{Read-HyperVExportReaderRequest $owner}|Should -Throw}
        }finally{[Console]::SetIn($prior);$readerInput.Dispose();$self.Dispose()}
    }
}

Describe 'Physical export actual binary stream framing with public NTFS files' -Skip:($env:OS -ne 'Windows_NT') {
    BeforeAll {
        Initialize-HyperVRecoveryMetadata
        Add-Type -TypeDefinition @'
using System;
using System.IO;
public sealed class PublicExportFailingOutput:MemoryStream {
  public bool FailWrite,FailFlush;
  public override void Write(byte[] bytes,int offset,int count) {if(FailWrite)throw new IOException("Fixed public write refusal");base.Write(bytes,offset,count);}
  public override void Flush(){if(FailFlush)throw new IOException("Fixed public flush refusal");base.Flush();}
}
'@
    }
    It 'writes exact bytes or retains same input after synchronous <Case>' -ForEach @(
        @{Case='positive'},@{Case='short'},@{Case='extra'},@{Case='wrong-hash'},@{Case='native-change'},@{Case='write'},@{Case='flush'}
    ) {
        param($Case)
        $directory=Join-Path ([IO.Path]::GetTempPath()) ('gaia-export-reader-public-'+[Guid]::NewGuid().ToString('D'))
        New-Item -ItemType Directory -Path $directory|Out-Null
        $bytes=[byte[]]::new(131073)
        for($index=0;$index -lt $bytes.Length;$index++){$bytes[$index]=[byte]($index%256)}
        $path=Join-Path $directory 'public-input.bin';[IO.File]::WriteAllBytes($path,$bytes)
        $inventoryPath=Join-Path $directory 'public-inventory.json';[IO.File]::WriteAllText($inventoryPath,'{}')
        $handle=[GaiaHyperVRecoveryMetadata]::OpenPayloadRead($path)
        $payload=[IO.FileStream]::new($handle,[IO.FileAccess]::Read,65536,$false)
        $inventory=[IO.File]::Open($inventoryPath,'Open','Read','Read')
        $output=[PublicExportFailingOutput]::new();$info=[GaiaHyperVRecoveryMetadata]::Read($handle)
        $row=New-ReaderTestRow;$file=$row.file;$file.bytes=$bytes.Length;$file.sha256=Get-HyperVRecoverySha $bytes
        $file.nativeFileIdentity=[pscustomobject]@{volume=$info.Volume.ToString('x8');fileId=$info.FileHigh.ToString('x8')+$info.FileLow.ToString('x8');created=$info.CreationHigh.ToString('x8')+$info.CreationLow.ToString('x8')}
        $owner=[pscustomobject]@{PayloadStream=$payload;PayloadHandle=$handle;PayloadInfo=$info;Output=$output;
            InventoryFile=$inventory;InventoryInfo=([GaiaHyperVRecoveryMetadata]::Read($inventory.SafeFileHandle));
            MetadataOwner=[pscustomobject]@{TopologyMetadata=$null};MainMetadata=$null;SelfMetadata=$null;Hash=$null;Buffer=$null;
            Request=[pscustomobject]@{selectionSha256=('a'*64);exportEffectSha256=('b'*64);inventorySha256=('c'*64)}}
        # The framing component exercises actual original native input and output streams.
        # Installed controller/ACL/bootstrap authority is a separate native qualification gate.
        Mock Assert-HyperVRecoveryMetadata {}
        Mock Assert-HyperVExportReaderTopology {} # Framing-only case; separate raw-topology cases exercise this actual function.
        switch -CaseSensitive ($Case){
            'short'{$file.bytes++};'extra'{$file.bytes--};'wrong-hash'{$file.sha256='f'*64}
            'native-change'{$changed=$info;$changed.CreationLow++;$owner.PayloadInfo=$changed}
            'write'{$output.FailWrite=$true};'flush'{$output.FailFlush=$true}
        }
        try{
            if($Case -ceq 'positive'){
                Write-HyperVExportReaderFrame $owner $file
                $frame=$output.ToArray();[Text.Encoding]::ASCII.GetString($frame,0,8)|Should -BeExactly 'GAIAHVE1'
                $length=[byte[]]::new(4);[Array]::Copy($frame,8,$length,0,4);if([BitConverter]::IsLittleEndian){[Array]::Reverse($length)}
                $headerLength=[BitConverter]::ToUInt32($length,0)
                $header=[Text.UTF8Encoding]::new($false,$true).GetString($frame,12,$headerLength)|ConvertFrom-Json
                $header.bytes|Should -BeExactly $bytes.Length.ToString();$header.sha256|Should -BeExactly $file.sha256
                $header.nativeFileIdentity.fileId|Should -BeExactly $file.nativeFileIdentity.fileId
                $frame.Length|Should -Be (12+$headerLength+$bytes.Length)
                $body=[byte[]]::new($bytes.Length);[Array]::Copy($frame,12+$headerLength,$body,0,$body.Length)
                [Convert]::ToBase64String($body)|Should -BeExactly ([Convert]::ToBase64String($bytes))
            }else{{Write-HyperVExportReaderFrame $owner $file}|Should -Throw}
            [object]::ReferenceEquals($owner.PayloadStream,$payload)|Should -BeTrue
            $payload.CanRead|Should -BeTrue;$handle.IsClosed|Should -BeFalse
            [object]::ReferenceEquals($owner.Output,$output)|Should -BeTrue
        }finally{
            # Only test-owned PUBLIC synchronous streams after the component returns. No live
            # production reader/process owner was created or abandoned by this component test.
            if($null -ne $owner.Hash){$owner.Hash.Dispose()};$payload.Dispose();$inventory.Dispose();$output.Dispose()
        }
    }
}

Describe 'Physical reader independently binds same held raw topology before and after payload' {
    It 'refuses refreshed or foreign inventory when original raw D fullSHA or selection differs <Case>' -ForEach @(
        @{Case='positive'},@{Case='inventory-D'},@{Case='inventory-h'},@{Case='inventory-selection'},
        @{Case='changed-template'},@{Case='changed-token'},@{Case='metadata-D'},@{Case='metadata-h'}
    ) {
        param($Case)
        $raw=[Convert]::FromBase64String('eyJ2ZXJzaW9uIjoyLCJjYXB0dXJlIjp7ImV4cG9ydFJlZmVyZW5jZSI6IlBVQkxJQ19FWFBPUlQiLCJleHBvcnRQYXJlbnQiOiJDOlxcUFVCTElDXFzpm6rwn5iAIiwicmVhZGVyU2NyaXB0U2hhMjU2IjoiYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYSJ9LCJob3N0VXVpZCI6IjExMTExMTExLTExMTEtNDExMS04MTExLTExMTExMTExMTExMSIsInByaW5jaXBhbFNpZCI6IlMtMS01LTIxLTEtMi0zLTEwMDEiLCJzZWxlY3Rpb25TaGEyNTYiOiIwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwIiwib3JpZ2luYWxTaGEyNTYiOiJhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhIiwic291cmNlcyI6W3siaWQiOiIxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEiLCJjb25maWd1cmF0aW9uSWQiOiJQVUJMSUNfQ09ORklHIiwiY3JlYXRpb25UaW1lIjoiMjAyNi0xMC0yOVQwMDowMDowMC4wMDAwMDAwWiIsImRpc2tzIjpbeyJwYXRoIjoiQzpcXFBVQkxJQ1xcc291cmNlLnZoZHgiLCJ2b2x1bWUiOiIwMDAwMDAwMSIsImZpbGVJZCI6IjAwMDAwMDAwMDAwMDAwMDIiLCJjcmVhdGVkIjoiMDAwMDAwMDAwMDAwMDAwMyIsImRpc2tJZGVudGlmaWVyIjoiMTExMTExMTEtMTExMS00MTExLTgxMTEtMTExMTExMTExMTExIiwiY29udHJvbGxlclR5cGUiOiJTQ1NJIiwiY29udHJvbGxlck51bWJlciI6MCwiY29udHJvbGxlckxvY2F0aW9uIjowfV0sIm5pY3MiOltdfV0sInJlc291cmNlcyI6W3sicmVmZXJlbmNlIjoiUFVCTElDIiwicGh5c2ljYWxJZGVudGl0eSI6IlBVQkxJQyIsImluY2FybmF0aW9uIjoib3JpZ2luYWwiLCJjb21wb25lbnQiOiJtYWNoaW5lLWRhdGEiLCJ2bUlkIjoiMTExMTExMTEtMTExMS00MTExLTgxMTEtMTExMTExMTExMTExIiwiZGlza0ZpbGVJZHMiOlsiMDAwMDAwMDAwMDAwMDAwMiJdfV0sInByb3RlY3RlZFJlc291cmNlcyI6W3sicmVmZXJlbmNlIjoiUFVCTElDX0VYVEVSTkFMIiwicGh5c2ljYWxJZGVudGl0eSI6IlBVQkxJQ19FWFRFUk5BTCIsImluY2FybmF0aW9uIjoib3JpZ2luYWwiLCJraW5kIjoiY29udHJvbC1wbGFuZSIsInJvbGUiOiJleHRlcm5hbCIsImNvbXBvbmVudCI6Im5vbmUiLCJ2bUlkIjoiMjIyMjIyMjItMjIyMi00MjIyLTgyMjItMjIyMjIyMjIyMjIyIiwiY29uZmlndXJhdGlvbklkIjoiUFVCTElDX1BST1RFQ1RFRCIsImNyZWF0aW9uVGltZSI6IjIwMjYtMTAtMjlUMDA6MDA6MDAuMDAwMDAwMFoiLCJwYXRoIjoiQzpcXFBVQkxJQ1xcZXh0ZXJuYWwudmhkeCIsInZvbHVtZSI6IjAwMDAwMDAxIiwiZmlsZUlkIjoiMDAwMDAwMDAwMDAwMDAxMiIsImNyZWF0ZWQiOiIwMDAwMDAwMDAwMDAwMDAzIiwiZGlza0lkZW50aWZpZXIiOiIyMjIyMjIyMi0yMjIyLTQyMjItODIyMi0yMjIyMjIyMjIyMjIifV0sIndyaXRlcnMiOlt7ImRvbWFpbiI6Im1hY2hpbmVzIiwiYmluZGluZ3MiOlt7InJlZmVyZW5jZSI6IlBVQkxJQyIsInZtSWQiOiIxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEifV19XSwibWFuYWdlbWVudE93bmVycyI6WyJTLTEtNS0yMS0xLTItMy0xMDAxIl0sIm1vZHVsZXMiOlt7Im5hbWUiOiJIeXBlci1WIiwic2hhMjU2IjoiYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYSIsImd1aWQiOiIxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEiLCJ2ZXJzaW9uIjoiMS4wIn1dfQ==');$encoding=[Text.UTF8Encoding]::new($false,$true)
        $stream=[IO.MemoryStream]::new($raw,$true);$topology=$encoding.GetString($raw)|ConvertFrom-Json
        $full=Get-HyperVRecoverySha $raw;$template='73f2d0790120b582827b81c7a44bda8e415b5c4f00eef05d69653cbb6f57fcce'
        $metadata=[pscustomobject]@{TopologyFile=$stream;TopologyMetadata=$null;TopologySha256=$full;TopologyTemplateSha256=$template}
        $owner=[pscustomobject]@{MetadataOwner=$metadata;Topology=$topology;Request=[pscustomobject]@{selectionSha256=('0'*64)};
            Inventory=[pscustomobject]@{selectionSha256=('0'*64);topologySha256=$full;topologyTemplateSha256=$template}}
        Mock Assert-HyperVRecoveryMetadata {} # Native identity has its original separate actual NTFS cases.
        try{
            Assert-HyperVExportReaderTopology $owner # Same original raw file initially passes.
            switch -CaseSensitive ($Case){
                'inventory-D'{$owner.Inventory.topologyTemplateSha256='f'*64}
                'inventory-h'{$owner.Inventory.topologySha256='f'*64}
                'inventory-selection'{$owner.Inventory.selectionSha256='f'*64}
                'metadata-D'{$metadata.TopologyTemplateSha256='f'*64}
                'metadata-h'{$metadata.TopologySha256='f'*64}
                'changed-template'{
                    $text=$encoding.GetString($raw).Replace('PUBLIC_EXPORT','OTHER__EXPORT');$changed=$encoding.GetBytes($text)
                    $stream.Position=0;$stream.Write($changed,0,$changed.Length)
                    $metadata.TopologySha256=Get-HyperVRecoverySha $changed;$owner.Inventory.topologySha256=$metadata.TopologySha256
                }
                'changed-token'{
                    $text=$encoding.GetString($raw).Replace(('0'*64),('a'*64));$changed=$encoding.GetBytes($text)
                    $stream.Position=0;$stream.Write($changed,0,$changed.Length)
                    $metadata.TopologySha256=Get-HyperVRecoverySha $changed;$owner.Inventory.topologySha256=$metadata.TopologySha256
                    (Get-HyperVRecoveryTopologyTemplateSha256 $changed)|Should -BeExactly $template
                }
            }
            if($Case -ceq 'positive'){Assert-HyperVExportReaderTopology $owner}
            else{{Assert-HyperVExportReaderTopology $owner}|Should -Throw}
            [object]::ReferenceEquals($metadata.TopologyFile,$stream)|Should -BeTrue;$stream.CanRead|Should -BeTrue
        }finally{$stream.Dispose()}
    }
}

Describe 'Current dedicated execution producer and binary reader use the same closed mode' {
    BeforeAll {
        function New-CurrentExecutionReaderTopology {
            $id='11111111-1111-4111-8111-111111111111';$sid='S-1-5-21-1-2-3-1001'
            return [pscustomobject][ordered]@{version=3;profile='gaia-current-execution-source-capture-v1';
                operationId='22222222-2222-4222-8222-222222222222';sourceIdentitySha256=('a'*64);hostUuid=$id;principalSid=$sid;
                selectionSha256=('0'*64);originalSha256=('b'*64);
                sources=@([pscustomobject]@{id=$id;configurationId='PUBLIC_DEDICATED_CONFIG';creationTime='2026-11-16T00:00:00.0000000Z';
                    disks=@([pscustomobject]@{controllerType='SCSI';controllerNumber=0;controllerLocation=0;path='C:\PUBLIC\execution.vhdx';
                        volume='00000001';fileId='0000000000000002';created='0000000000000003';diskIdentifier=$id});nics=@()});
                resources=@([pscustomobject]@{reference='PUBLIC_EXECUTION';physicalIdentity='PUBLIC_EXECUTION';incarnation='original';
                    component='machine-data';vmId=$id;diskFileIds=@('0000000000000002')});protectedResources=@();
                writers=@([pscustomobject]@{domain='machines';bindings=@([pscustomobject]@{reference='PUBLIC_EXECUTION';vmId=$id})},
                    [pscustomobject]@{domain='privileged-control';bindings=@([pscustomobject]@{reference='PUBLIC_HOST_OWNER';vmId=('host:'+$sid)})});
                managementOwners=@($sid);modules=@([pscustomobject]@{name='Hyper-V';sha256=('c'*64);guid=$id;version='1.0'});
                capture=[pscustomobject]@{exportReference='PUBLIC_EXPORT';exportParent='C:\PUBLIC\export';readerScriptSha256=('d'*64)}}
        }
    }
    It 'accepts the actual strict current producer topology at the reader metadata mode boundary' {
        $value=New-CurrentExecutionReaderTopology
        # Actual producer DATA parser/template hashing and actual reader mode
        # guard, not a VM/custody stand-in. No fixed production path is opened.
        foreach($withNic in @($false,$true)){
            $value=New-CurrentExecutionReaderTopology
            if($withNic){
                $value.sources[0].nics=@([pscustomobject]@{id='PUBLIC_ORIGINAL_NIC';macAddress='00155D000001'})
                # Exercise the actual original native DATA row consumer too;
                # this object is not a claimed live VM/adapter observation.
                Assert-HyperVRecoveryNic ([pscustomobject]@{Id='PUBLIC_ORIGINAL_NIC';MacAddress='00155D000001';
                    SwitchId=[Guid]::Empty;SwitchName=''}) $value.sources[0].nics
            }
            Assert-HyperVExecutionCaptureTopology $value
            $raw=ConvertTo-HyperVRecoveryBytes $value
            (Get-HyperVRecoveryTopologyTemplateSha256 $raw)|Should -Match '^[a-f0-9]{64}$'
            Assert-HyperVExportReaderMode $value $value.principalSid
        }
    }
    It 'preserves the old mode2 principal guard while rejecting current foreign/future shapes <Case>' -ForEach @(
        @{Case='legacy2'},@{Case='future4'},@{Case='wrong-profile'},@{Case='foreign-principal'},
        @{Case='missing-source'},@{Case='fake-backend-domain'},@{Case='extra-field'}
    ) {
        param($Case)
        $value=New-CurrentExecutionReaderTopology;$sid=$value.principalSid
        if($Case -ceq 'legacy2'){
            # The complete strict legacy topology reader remains upstream. This
            # exercises only its unchanged version2/principal mode condition.
            Assert-HyperVExportReaderMode ([pscustomobject]@{version=2;principalSid=$sid}) $sid
            {Assert-HyperVExportReaderMode ([pscustomobject]@{version=2;principalSid='foreign'}) $sid}|Should -Throw
        }else{
            switch -CaseSensitive ($Case){
                'future4'{$value.version=4};'wrong-profile'{$value.profile='other-profile'}
                'foreign-principal'{$value.principalSid='S-1-5-21-9-9-9-1001'}
                'missing-source'{$value.sources=@()};'fake-backend-domain'{$value.resources[0].component='backend-config'}
                'extra-field'{$value|Add-Member NoteProperty inventedSourceRoot ('f'*64)}
            }
            {Assert-HyperVExportReaderMode $value $sid}|Should -Throw
        }
    }
}


Describe 'Current composite source Q uses the actual direct-disk producer geometry' {
    BeforeAll {
        $currentTokens=$null;$currentErrors=$null
        $currentAst=[System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Write-HyperVRecoveryImport.ps1'),[ref]$currentTokens,[ref]$currentErrors)
        if($currentErrors.Count -ne 0){throw 'Current source Q script syntax refused'}
        foreach($name in @('Assert-Import','Assert-ImportRelativeName','Assert-ColdFields','Assert-ColdInteger','Assert-ColdRelativeName','Get-ColdPlannedGeometry')){
            $definition=@($currentAst.FindAll({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $name},$true))
            if($definition.Count -ne 1){throw 'Missing/duplicate actual current Q producer owner'}
            . ([ScriptBlock]::Create($definition[0].Extent.Text))
        }
        function New-CurrentSourceQGeometry {
            [pscustomobject]@{ColdSelectedWorking=@();ColdVm=$null;ColdPhase='source-inspected';ColdGeometry=$null;
                ColdSourceInventory=[pscustomobject]@{files=@(
                    [pscustomobject]@{relativeName='inputs/input-00000.vhd';participant='azure-backend'},
                    [pscustomobject]@{relativeName='inputs/input-00001.vhdx';participant='execution'})};
                ColdPolicy=[pscustomobject]@{workingDisks=@(
                    [pscustomobject]@{relativeName='inputs/input-00000.vhd';role='observation-working';attachmentOrdinal=1;rootOrdinals=@(0)},
                    [pscustomobject]@{relativeName='inputs/input-00001.vhdx';role='observation-working';attachmentOrdinal=2;rootOrdinals=@(1)},
                    [pscustomobject]@{relativeName='inputs/input-00000.vhd';role='engine-working';attachmentOrdinal=3;rootOrdinals=@(0)})}}
        }
    }
    It 'keeps both original disks but only genuine backend engine copies <Case>' -ForEach @(
        @{Case='positive'},@{Case='missing-execution'},@{Case='execution-engine'},@{Case='duplicate-observation'},
        @{Case='foreign-path'},@{Case='wrong-attachment'},@{Case='recipient-role'},@{Case='unknown-field'},@{Case='late-phase'}
    ) {
        param($Case)
        $owner=New-CurrentSourceQGeometry
        switch -CaseSensitive ($Case){
            'missing-execution'{$owner.ColdPolicy.workingDisks=$owner.ColdPolicy.workingDisks[0,2]}
            'execution-engine'{$owner.ColdPolicy.workingDisks[2].relativeName='inputs/input-00001.vhdx'}
            'duplicate-observation'{$owner.ColdPolicy.workingDisks[1].relativeName='inputs/input-00000.vhd'}
            'foreign-path'{$owner.ColdPolicy.workingDisks[1].relativeName='foreign/source.vhdx'}
            'wrong-attachment'{$owner.ColdPolicy.workingDisks[2].attachmentOrdinal=7}
            'recipient-role'{$owner.ColdPolicy.workingDisks[2].role='recipient-effective'}
            'unknown-field'{$owner.ColdPolicy.workingDisks[0]|Add-Member NoteProperty nativeAuthority 'DTO'}
            'late-phase'{$owner.ColdPhase='guest-bound'}
        }
        if($Case -ceq 'positive'){
            $actual=Get-ColdPlannedGeometry $owner
            $actual.version|Should -Be 2;$actual.stagedInputFiles|Should -Be 2
            $actual.observationDisks|Should -Be 2;$actual.engineDisks|Should -Be 1
        }else{{Get-ColdPlannedGeometry $owner}|Should -Throw -ExpectedMessage 'Original physical import refused'}
    }
}
