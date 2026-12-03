#Requires -Version 5.1
[CmdletBinding()]
param([switch]$Cold)
# Original source-Q responsibilities only; default/import is inert.
# No recipient, publisher, transform or application activation entry exists.
$script:ImportOwner=$null
$script:ColdImportOwner=$null
function Assert-Import([bool]$Value){if(-not $Value){throw 'Original physical import refused'}}

function Hold-Import($Owner,$Record){
 if($null -eq $Owner.First){$Owner.First=$Record};$Owner.Refused=$true
 while($true){try{[Threading.Thread]::Sleep(200)}catch{if($null -eq $Owner.ObserverError){$Owner.ObserverError=$_}}}
}

function New-ImportOwner {
 return [pscustomobject]@{First=$null;ObserverError=$null;Refused=$false;EntryEntered=$false;Input=$null;Output=$null;Policy=$null;PolicyFile=$null;ProtectFile=$null;TopologyFile=$null;
 PolicyBytes=$null;ProtectBytes=$null;TopologyBytes=$null;ImporterFile=$null;SourceTopology=$null;Modules=[Collections.Generic.List[object]]::new();Header=$null;HeaderSha=$null;RestoreParent=$null;Topology=$null;PrincipalSid=$null;
 Files=[Collections.Generic.List[object]]::new();Directories=[Collections.Generic.List[object]]::new();Records=[Collections.Generic.List[object]]::new();
 Registered=[Collections.Generic.List[object]]::new();BeforeDisks=[Collections.Generic.List[object]]::new();Comparisons=[Collections.Generic.List[object]]::new();
 Jobs=[Collections.Generic.List[object]]::new();Born=[Collections.Generic.List[object]]::new();Imported=[Collections.Generic.List[object]]::new();
 PendingJob=$null;PendingVm=$null;PendingReport=$null;PendingDisk=$null;PendingFile=$null;PendingDirectory=$null;
 Observations=[Collections.Generic.List[object]]::new();ReplyBudget=$null;Sequence=0;OutputBytes=0;Closed=$false;Deadline=[Diagnostics.Stopwatch]::StartNew()}
}

function Read-ImportExactly($Source,[int]$Count){
 Assert-Import ($Count -ge 0 -and $Count -le 131072);$bytes=[byte[]]::new($Count);$position=0
 while($position -lt $Count){$read=$Source.Read($bytes,$position,$Count-$position);Assert-Import ($read -gt 0);$position+=$read}
 return ,$bytes
}

function Get-ImportSha([byte[]]$Bytes){
 $sha=[Security.Cryptography.SHA256]::Create()
 try{return ([BitConverter]::ToString($sha.ComputeHash($Bytes))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
}

function Assert-ImportRelativeName([string]$Value){
 Assert-Import ($Value.Length -gt 0 -and $Value.Length -le 1024 -and -not $Value.StartsWith('/') -and -not $Value.Contains('\') -and -not $Value.Contains(':'))
 foreach($part in $Value.Split('/')){
  Assert-Import ($part.Length -gt 0 -and $part.Length -le 255 -and $part -cne '.' -and $part -cne '..' -and $part -notmatch '[<>:"|?*]' -and $part -notmatch '[. ]$')
  foreach($character in $part.ToCharArray()){Assert-Import (-not [char]::IsControl($character))}
  $stem=$part.Split('.')[0].TrimEnd(' ').ToUpperInvariant()
  Assert-Import (@('CON','PRN','AUX','NUL','CLOCK$','CONIN$','CONOUT$') -cnotcontains $stem)
  if($stem.Length -eq 4 -and ($stem.StartsWith('COM',[StringComparison]::Ordinal) -or $stem.StartsWith('LPT',[StringComparison]::Ordinal))){
   $suffix=[int][char]$stem[3]
   Assert-Import (-not (($suffix -ge 49 -and $suffix -le 57) -or @(0xb9,0xb2,0xb3) -contains $suffix))
  }
 }
}

function Initialize-ImportNative {
 if('GaiaOriginalImportFile' -as [type]){return}
 Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public sealed class GaiaOriginalImportFile {
 [StructLayout(LayoutKind.Sequential)] public struct Info {
  public uint Attributes,CreationLow,CreationHigh,AccessLow,AccessHigh,WriteLow,WriteHigh,Volume,SizeHigh,SizeLow,Links,FileHigh,FileLow;
 }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern IntPtr CreateFileW(string p,uint a,uint s,IntPtr x,uint c,uint f,IntPtr t);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern bool CreateDirectoryW(string path,IntPtr security);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool ReadFile(IntPtr h,byte[] b,uint n,out uint r,IntPtr o);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFilePointerEx(IntPtr h,long p,out long actual,uint method);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool WriteFile(IntPtr h,byte[] b,uint n,out uint r,IntPtr o);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(IntPtr h,out Info info);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool FlushFileBuffers(IntPtr h);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern uint GetFinalPathNameByHandleW(IntPtr h,StringBuilder b,uint n,uint f);
 public IntPtr Handle=IntPtr.Zero;public bool Entered,Returned,CloseEntered,CloseReturned,CloseSucceeded;public Exception First;
 Exception Error(string stage){var e=new Win32Exception(Marshal.GetLastWin32Error(),stage);if(First==null)First=e;return e;}
 public void Open(string path,bool create) {
  if(Entered)throw new InvalidOperationException("ORIGINAL_OPEN_ONCE");Entered=true;
  Handle=CreateFileW(@"\\?\"+path,create?0xC0020080:0x80020080,3,IntPtr.Zero,create?1u:3u,0x00200000,IntPtr.Zero);Returned=true;
  if(Handle==IntPtr.Zero||Handle==new IntPtr(-1))throw Error("ORIGINAL_OPEN_REFUSED");
 }
 public void OpenExistingWritable(string path) {
  if(Entered)throw new InvalidOperationException("ORIGINAL_OPEN_ONCE");Entered=true;
  Handle=CreateFileW(@"\\?\"+path,0x40020080,3,IntPtr.Zero,3u,0x00200000,IntPtr.Zero);Returned=true;
  if(Handle==IntPtr.Zero||Handle==new IntPtr(-1))throw Error("ORIGINAL_EXISTING_WRITABLE_OPEN_REFUSED");
 }
 void Live(){if(!Returned||CloseEntered||Handle==IntPtr.Zero||Handle==new IntPtr(-1))throw new InvalidOperationException("ORIGINAL_FILE_UNAVAILABLE");}
 public Info ReadInfo(){Live();Info i;if(!GetFileInformationByHandle(Handle,out i))throw Error("ORIGINAL_INFO_REFUSED");return i;}
 public string CurrentPath(){Live();var b=new StringBuilder(32768);uint n=GetFinalPathNameByHandleW(Handle,b,(uint)b.Capacity,0);if(n==0||n>=b.Capacity)throw Error("ORIGINAL_PATH_REFUSED");return b.ToString();}
 public static void CreateDirectoryOriginal(string path){if(!CreateDirectoryW(@"\\?\"+path,IntPtr.Zero))throw new Win32Exception(Marshal.GetLastWin32Error(),"ORIGINAL_DIRECTORY_CREATE_REFUSED");}
 public byte[] ReadAt(long position,int count){Live();long at;if(!SetFilePointerEx(Handle,position,out at,0)||at!=position)throw Error("ORIGINAL_SEEK_REFUSED");var b=new byte[count];uint n;if(!ReadFile(Handle,b,(uint)count,out n,IntPtr.Zero))throw Error("ORIGINAL_READ_REFUSED");if(n!=count)Array.Resize(ref b,(int)n);return b;}
 public void Write(byte[] b){Live();uint n;if(!WriteFile(Handle,b,(uint)b.Length,out n,IntPtr.Zero)||n!=b.Length)throw Error("ORIGINAL_WRITE_REFUSED");}
 public void Flush(){Live();if(!FlushFileBuffers(Handle))throw Error("ORIGINAL_FLUSH_REFUSED");}
 public void CloseOriginal(){Live();CloseEntered=true;bool ok=CloseHandle(Handle);CloseReturned=true;CloseSucceeded=ok;if(!ok)throw Error("ORIGINAL_CLOSE_REFUSED");}
}
'@ -ErrorAction Stop | Out-Null
}

function Get-ImportNativeTuple($File){
 $info=$File.ReadInfo();Assert-Import (($info.Attributes -band 0x410) -eq 0 -and $info.Links -eq 1)
 return [ordered]@{volume=$info.Volume.ToString('x8');fileId=$info.FileHigh.ToString('x8')+$info.FileLow.ToString('x8');
  created=$info.CreationHigh.ToString('x8')+$info.CreationLow.ToString('x8')}
}

function Assert-ImportNativeFile($File,$Original,[string]$Path){
 $current=Get-ImportNativeTuple $File
 foreach($name in @('volume','fileId','created')){Assert-Import ($current[$name] -ceq $Original[$name])}
 Assert-Import ($File.CurrentPath().Substring(4).Equals($Path,[StringComparison]::OrdinalIgnoreCase))
}

function Get-ImportGeometry($Vhd){
 Assert-Import ($Vhd -is [Microsoft.Vhd.PowerShell.VirtualHardDisk] -and $Vhd.VhdFormat.ToString() -ceq 'VHDX' -and
  @('Fixed','Dynamic') -ccontains $Vhd.VhdType.ToString() -and [string]::IsNullOrEmpty($Vhd.ParentPath))
 Assert-Import ($Vhd.Size -is [uint64] -and $Vhd.Size -gt 0 -and $Vhd.Size -le 70368744177664 -and
  $Vhd.LogicalSectorSize -is [uint32] -and $Vhd.PhysicalSectorSize -is [uint32] -and $Vhd.BlockSize -is [uint32] -and
  @(512,4096) -contains $Vhd.LogicalSectorSize -and @(512,4096) -contains $Vhd.PhysicalSectorSize -and ($Vhd.BlockSize -gt 0 -or $Vhd.VhdType.ToString() -ceq 'Fixed') -and $Vhd.BlockSize -le 268435456)
 return [ordered]@{size=$Vhd.Size;logicalSectorSize=$Vhd.LogicalSectorSize;physicalSectorSize=$Vhd.PhysicalSectorSize;
  blockSize=$Vhd.BlockSize;format='VHDX';type=$Vhd.VhdType.ToString();parentPath=''}
}

function Assert-ImportSameGeometry($Left,$Right){
 foreach($name in @('size','logicalSectorSize','physicalSectorSize','blockSize','format','type','parentPath')){Assert-Import ([object]::Equals($Left[$name],$Right[$name]))}
}

function Assert-ImportOffUnbound($Vm){
 Assert-Import ($Vm -is [Microsoft.HyperV.PowerShell.VirtualMachine] -and $Vm.State.ToString() -ceq 'Off' -and $Vm.AutomaticStartAction.ToString() -ceq 'Nothing')
 $adapters=$Vm.NetworkAdapters
 Assert-Import ($adapters -is [Collections.Generic.List[Microsoft.HyperV.PowerShell.VMNetworkAdapter]] -and $adapters.Count -le 64)
 foreach($nic in $adapters){Assert-Import ($nic -is [Microsoft.HyperV.PowerShell.VMNetworkAdapter] -and
  [string]::IsNullOrEmpty($nic.SwitchName) -and ($null -eq $nic.SwitchId -or $nic.SwitchId -eq [Guid]::Empty))}
}

function New-ColdImportOwner {
 $owner=New-ImportOwner
 foreach($pair in @(
  @('ColdPublishedMode',$null),@('ColdPublishedApplication',$null),@('ColdGuestClock',$null),@('ColdGuestClockSha256',$null),
  @('ColdPublishedClock',$null),@('ColdPublishedStages',[Collections.Generic.List[object]]::new()),@('ColdPublishedEndEntered',$false),@('ColdPublishedEnded',$false),
  @('ColdHeader',$null),@('ColdPolicy',$null),@('ColdParent',$null),@('ColdPipe',$null),@('ColdPipeOpenEntered',$false),
  @('ColdPipeOpenReturned',$false),@('ColdVm',$null),@('ColdConfiguration',$null),@('ColdNative',$null),@('ColdPhase','initial'),@('ColdInputBytes',[long]0),
  @('ColdPending',$null),@('ColdCollectorActive',$false),@('ColdCollectorComplete',$false),@('ColdConsumerEnd',$false),
  @('ColdBulkBytes',[long]0),@('ColdNativeBytes',[long]0),@('ColdReplyBytes',[long]0),@('ColdPolicyFile',$null),
  @('ColdControlCount',0),@('ColdControlBytes',[long]0),@('ColdCollectorNonce',$null),@('ColdCollectorStreamSha256',$null),
  @('ColdSourceNormalEntered',$false),@('ColdSourceNormalReturned',$false),@('ColdSourceBeginNonce',$null),
  @('ColdRecipientNormalEntered',$false),@('ColdRecipientNormalReturned',$false),
  @('ColdRecipientInstalled',[Collections.Generic.List[object]]::new()),
  @('ColdSourcePhaseEntered',$false),@('ColdSourcePhaseReturned',$false),@('ColdSourcePhaseEnded',$false),@('ColdSourcePhaseObservation',$null),@('ColdSourcePhaseSha256',$null),
  @('ColdSourcePhaseInputEntered',$false),@('ColdSourcePhaseInputReturned',$false),@('ColdSourcePhaseInputInstalled',$null),
  @('ColdSourcePhaseExecEntered',$false),@('ColdSourcePhaseExecReturned',$false),@('ColdSourcePhaseExecResult',$null),
  @('ColdRecipientPhaseEntered',$false),@('ColdRecipientPhaseReturned',$false),@('ColdRecipientPhaseEnded',$false),@('ColdRecipientPhaseObservation',$null),@('ColdRecipientPhaseSha256',$null),
  @('ColdRecipientPhaseInputEntered',$false),@('ColdRecipientPhaseInputReturned',$false),@('ColdRecipientPhaseInputInstalled',$null),
  @('ColdRecipientPhaseExecEntered',$false),@('ColdRecipientPhaseExecReturned',$false),@('ColdRecipientPhaseExecResult',$null),
  @('ColdRecipientPhaseBegin',$null),@('ColdRecipientPhaseBeginSha256',$null),@('ColdRecipientPhaseProgramSha256',$null),
  @('ColdNativeDomain',$null),@('ColdServiceAttempt',$null),@('ColdTransform',$null),@('ColdInitialPhases',[Collections.Generic.List[object]]::new()),@('ColdInitialAgentEntered',$false),@('ColdInitialAgentReturned',$false),@('ColdInitialAgentEnded',$false),@('ColdInitialAgentFiles',$null),@('ColdInitialAgentVerification',$null),@('ColdInitialAgentObservationSha256',$null),
  @('ColdInitialSubjectFiles',[Collections.Generic.List[object]]::new()),@('ColdInitialSubjectEntered',$false),@('ColdInitialSubjectReturned',$false),@('ColdInitialSubjectAcknowledged',$false),@('ColdInitialSubjectSha256',$null),
  @('ColdDefinitionFiles',[Collections.Generic.List[object]]::new()),@('ColdGuestSettlement',$null),@('ColdObservationCloseEntered',$false),@('ColdObservationCloseReturned',$false),
  @('ColdMounts',[Collections.Generic.List[object]]::new()),@('ColdFiles',[Collections.Generic.List[object]]::new()),
  @('ColdWorking',[Collections.Generic.List[object]]::new()),@('ColdImported',[Collections.Generic.List[object]]::new()),
  @('ColdNics',[Collections.Generic.List[object]]::new()),@('ColdAcl',[Collections.Generic.List[object]]::new()),
  @('ColdOriginals',[Collections.Generic.List[object]]::new()),@('ColdRegistered',[Collections.Generic.List[object]]::new()),
  @('ColdExportInventory',$null),@('ColdExportRows',[Collections.Generic.List[object]]::new()),@('ColdExportEntered',$false),@('ColdExportReturned',$false),@('ColdExportAcknowledged',$false),@('ColdExportDescriptorSha256',$null),
  @('ColdJobAttempts',[Collections.Generic.List[object]]::new()),@('ColdStartEntered',$false),@('ColdStartReturned',$false),
  @('ColdCreateEntered',$false),@('ColdCreateReturned',$false),@('ColdRemovedNics',[Collections.Generic.List[object]]::new()),@('ColdConfigurationCalls',[Collections.Generic.List[object]]::new()),
  @('ColdSourceEnumerators',[Collections.Generic.List[object]]::new()),@('ColdSourceDirectories',[Collections.Generic.List[object]]::new()),
  @('ColdGuestReservations',[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)),
  @('ColdCopyTargets',[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)),
  @('ColdNormalNetworkEntered',$false),@('ColdNormalNetworkReturned',$false),
  @('ColdSourceComparisons',[Collections.Generic.List[object]]::new()),
  @('ColdMetadataFiles',[Collections.Generic.List[object]]::new()),@('ColdMetadataDirectory',$null),@('ColdGeometry',$null),
  @('ColdShutdownEntered',$false),@('ColdShutdownReturned',$false),
  @('ColdPayloadFiles',[Collections.Generic.List[object]]::new()),@('ColdOriginalInputEntered',$false),
  @('ColdOriginalInputReturned',$false),@('ColdPipeBuffer',[byte[]]::new(0)),
  @('ColdGuestControlCount',0),@('ColdGuestControlBytes',[long]0),@('ColdGuestReplyCount',0),@('ColdGuestReplyBytes',[long]0),
  @('ColdSourceInventory',$null),@('ColdExtracted',[Collections.Generic.List[object]]::new()),
  @('ColdSelectedWorking',[Collections.Generic.List[object]]::new()),@('ColdAttachmentCalls',[Collections.Generic.List[object]]::new())
 )){$owner|Add-Member -NotePropertyName $pair[0] -NotePropertyValue $pair[1]}
 return $owner
}

function Read-ColdExactly($Source,[int]$Count){
 Assert-Import ($Count -ge 0 -and $Count -le 1048576);$buffer=[byte[]]::new($Count);$offset=0
 while($offset -lt $Count){$got=$Source.Read($buffer,$offset,$Count-$offset);Assert-Import ($got -gt 0);$offset+=$got};return ,$buffer
}

function Read-ColdU32([byte[]]$Bytes,[int]$Offset=0){
 Assert-Import ($Offset -ge 0 -and $Bytes.Length -ge $Offset+4)
 return [uint32]([uint64]$Bytes[$Offset]*16777216+[uint64]$Bytes[$Offset+1]*65536+[uint64]$Bytes[$Offset+2]*256+$Bytes[$Offset+3])
}

function Write-ColdU32([uint32]$Value){return ,[byte[]]@([byte](($Value -shr 24)-band 255),[byte](($Value -shr 16)-band 255),[byte](($Value -shr 8)-band 255),[byte]($Value-band 255))}

function ConvertTo-ColdCanonicalNode($Value){
 if($null -eq $Value){return $null}
 if($Value -is [string]){Assert-Import (-not $Value.Contains([char]0));return $Value}
 if($Value -is [bool]){return $Value}
 if($Value -is [byte] -or $Value -is [int16] -or $Value -is [int] -or $Value -is [long] -or $Value -is [uint32] -or $Value -is [uint64]){
  Assert-Import ($Value -ge 0 -and $Value -le 9007199254740991);return $Value}
 if($Value -is [Collections.IDictionary]){
  $names=[string[]]@($Value.Keys);[Array]::Sort($names,[StringComparer]::Ordinal);$result=[ordered]@{}
  foreach($name in $names){$result[$name]=ConvertTo-ColdCanonicalNode $Value[$name]};return $result}
 if($Value -is [array] -or $Value -is [Collections.IList]){
  $result=[Collections.Generic.List[object]]::new();foreach($item in $Value){$result.Add((ConvertTo-ColdCanonicalNode $item))};return ,$result.ToArray()}
 Assert-Import ($Value -is [pscustomobject]);$names=[string[]]@($Value.PSObject.Properties.Name);[Array]::Sort($names,[StringComparer]::Ordinal);$result=[ordered]@{}
 foreach($name in $names){$result[$name]=ConvertTo-ColdCanonicalNode $Value.$name};return $result
}

function ConvertTo-ColdBytes($Value){
 $ordered=ConvertTo-ColdCanonicalNode $Value;$text=ConvertTo-ColdJsonText $ordered
 return ,([Text.UTF8Encoding]::new($false,$true).GetBytes($text))
}

function ConvertTo-ColdJsonText($Value){
 # PS5 ConvertTo-Json's HTML escaping is not the agreed canonical UTF8 wire
 # recipe. Serialize the finite plain data tree explicitly, without a parser
 # roundtrip, culture numbers or re-evaluating native object properties.
 if($null -eq $Value){return 'null'}
 if($Value -is [bool]){if($Value){return 'true'}else{return 'false'}}
 if($Value -is [string]){
  $builder=[Text.StringBuilder]::new();[void]$builder.Append('"')
  :coldCharacters for($i=0;$i -lt $Value.Length;$i++){
   $code=[int][char]$Value[$i];Assert-Import ($code -ne 0)
   switch($code){
    34{[void]$builder.Append('\"');continue coldCharacters}
    92{[void]$builder.Append('\\');continue coldCharacters}
    8{[void]$builder.Append('\b');continue coldCharacters}
    9{[void]$builder.Append('\t');continue coldCharacters}
    10{[void]$builder.Append('\n');continue coldCharacters}
    12{[void]$builder.Append('\f');continue coldCharacters}
    13{[void]$builder.Append('\r');continue coldCharacters}
   }
   if($code -lt 32){[void]$builder.Append('\u'+$code.ToString('x4'));continue}
   if($code -ge 0xd800 -and $code -le 0xdbff){Assert-Import ($i+1 -lt $Value.Length)
    $low=[int][char]$Value[$i+1];Assert-Import ($low -ge 0xdc00 -and $low -le 0xdfff)
    [void]$builder.Append($Value[$i]);$i++;[void]$builder.Append($Value[$i]);continue}
   Assert-Import (-not ($code -ge 0xdc00 -and $code -le 0xdfff));[void]$builder.Append($Value[$i])
  };[void]$builder.Append('"');return $builder.ToString()
 }
 if($Value -is [Collections.IDictionary]){
  $parts=[Collections.Generic.List[string]]::new();foreach($key in $Value.Keys){$parts.Add((ConvertTo-ColdJsonText ([string]$key))+':'+(ConvertTo-ColdJsonText $Value[$key]))}
  return '{'+[string]::Join(',',$parts.ToArray())+'}'
 }
 if($Value -is [array] -or $Value -is [Collections.IList]){
  $parts=[Collections.Generic.List[string]]::new();foreach($item in $Value){$parts.Add((ConvertTo-ColdJsonText $item))}
  return '['+[string]::Join(',',$parts.ToArray())+']'
 }
 Assert-Import ($Value -is [byte] -or $Value -is [int16] -or $Value -is [int] -or $Value -is [long] -or $Value -is [uint32] -or $Value -is [uint64])
 Assert-Import ($Value -ge 0 -and $Value -le 9007199254740991);return $Value.ToString([Globalization.CultureInfo]::InvariantCulture)
}

function Read-ColdPacket($Owner){
 $length=Read-ColdU32 (Read-ColdExactly $Owner.Input 4);Assert-Import ($length -gt 0 -and $length -le 1048576)
 $raw=Read-ColdExactly $Owner.Input ([int]$length);$body=[byte[]]::new($raw.Length-1);[Array]::Copy($raw,1,$body,0,$body.Length)
 if($raw[0] -eq 1){
  Assert-Import ($body.Length -gt 0 -and $body.Length -lt 131072 -and $Owner.ColdControlCount -lt 128 -and
   $Owner.ColdControlBytes+$body.Length -le 1048576)
  $Owner.ColdControlCount++;$Owner.ColdControlBytes+=$body.Length
 }
 return [pscustomobject]@{Tag=[int]$raw[0];Body=$body}
}

function Read-ColdJson([byte[]]$Raw,[string[]]$Keys){
 Assert-Import ($Raw.Length -gt 0 -and $Raw.Length -lt 131072)
 $text=[Text.UTF8Encoding]::new($false,$true).GetString($Raw);$row=ConvertFrom-Json -InputObject $text -ErrorAction Stop
 Assert-Import ($row -is [pscustomobject]);$actual=@($row.PSObject.Properties.Name)
 if($null -ne $Keys){Assert-Import ($actual.Count -eq $Keys.Count);foreach($key in $Keys){Assert-Import ($actual -ccontains $key)}}
 $again=ConvertTo-ColdBytes $row;Assert-Import ($again.Length -eq $Raw.Length)
 for($i=0;$i -lt $Raw.Length;$i++){Assert-Import ($again[$i] -eq $Raw[$i])};return $row
}

function Write-ColdPacket($Owner,[byte]$Tag,[byte[]]$Body){
 Assert-Import ($Body.Length+1 -le 1048576);$prefix=Write-ColdU32 ([uint32]($Body.Length+1))
 $Owner.Output.Write($prefix,0,4);$Owner.Output.WriteByte($Tag);$Owner.Output.Write($Body,0,$Body.Length);$Owner.Output.Flush()
}

function Write-ColdReply($Owner,[string]$Phase,$Fields){
 Assert-Import ($Owner.Sequence -lt 128);$h=$Owner.ColdHeader
 $reply=[ordered]@{version=2;phase=$Phase;sequence=$Owner.Sequence;operationId=$h.operationId;claimSha256=$h.claim.sha256}
 if($null -ne $Fields){foreach($key in $Fields.Keys){Assert-Import (-not $reply.Contains($key));$reply[$key]=$Fields[$key]}}
 $raw=ConvertTo-ColdBytes $reply;Assert-Import ($raw.Length -lt 131072 -and $Owner.ColdReplyBytes+$raw.Length -le 1048576)
 $Owner.ColdReplyBytes+=$raw.Length;$Owner.Sequence++;Write-ColdPacket $Owner 1 $raw
}

function Write-ColdNativeObservation($Owner,[string]$Phase,$Births,$ActualNative){
 Assert-ColdParent $Owner;Assert-ColdModules $Owner
 Assert-Import (@('create-Q','assert-original') -ccontains $Phase -and $Owner.ColdMetadataFiles.Count -lt 128 -and
  $null -ne $ActualNative -and [object]::ReferenceEquals($ActualNative,$Owner.ColdNative))
 $sequence=$Owner.Sequence
 $body=[ordered]@{version=1;sequence=$sequence;phase=$Phase;operationId=$Owner.ColdHeader.operationId;
  claimSha256=$Owner.ColdHeader.claim.sha256;purpose=$Owner.ColdHeader.purpose;geometry=$Owner.ColdGeometry;births=$Births;actualNative=$ActualNative}
 Write-ColdMetadataFile $Owner $body
}

function Write-ColdMetadataFile($Owner,$Envelope){
 Assert-ColdParent $Owner;Assert-ColdModules $Owner
 $Phase=$Envelope.phase;$sequence=$Owner.Sequence
 Assert-Import ($Envelope.version -eq 1 -and $Envelope.sequence -eq $sequence -and
  $Envelope.operationId -ceq $Owner.ColdHeader.operationId -and $Envelope.claimSha256 -ceq $Owner.ColdHeader.claim.sha256 -and
  $Envelope.purpose -ceq 'source-Q' -and $Owner.ColdMetadataFiles.Count -lt 128)
 Assert-ColdFields $Envelope @('version','sequence','phase','operationId','claimSha256','purpose','geometry','births','actualNative')
 Assert-Import (@('create-Q','assert-original') -ccontains $Phase -and [object]::ReferenceEquals($Envelope.actualNative,$Owner.ColdNative))
 $raw=ConvertTo-ColdBytes $Envelope
 # Separate fixed metadata file lane. CONTROL remains <128KiB per record,
 # <=1MiB/128 records; the observer's original five-record wire is unchanged.
 Assert-Import ($raw.Length -gt 0 -and $raw.Length -le 4194304)
 if($null -eq $Owner.ColdMetadataDirectory){$Owner.ColdMetadataDirectory=New-ColdDirectory $Owner 'metadata'}
 $path=$Owner.ColdMetadataDirectory.Path+'\native-'+$sequence.ToString('D3',[Globalization.CultureInfo]::InvariantCulture)+'.json'
 $held=[pscustomobject]@{Sequence=$sequence;Phase=$Phase;Path=$path;Bytes=$raw.Length;Sha256=(Get-ImportSha $raw);
  Writer=[GaiaOriginalImportFile]::new();Reader=$null;Native=$null;ReadEntered=$false;ReadReturned=$false;Sent=$false}
 $Owner.ColdMetadataFiles.Add($held)
 $held.Writer.Open($path,$true);$held.Native=Get-ImportNativeTuple $held.Writer
 $held.Writer.Write($raw);$held.Writer.Flush();Assert-ImportNativeFile $held.Writer $held.Native $path
 Assert-Import ((Get-ColdFileLength $held.Writer) -eq $raw.Length)
 $held.Reader=[GaiaOriginalImportFile]::new();$held.ReadEntered=$true;$held.Reader.Open($path,$false);$held.ReadReturned=$true
 Assert-ImportNativeFile $held.Reader $held.Native $path
 $before=$held.Reader.ReadAt(0,$raw.Length)
 Assert-Import ($before.Length -eq $raw.Length -and (Get-ImportSha $before) -ceq $held.Sha256 -and $held.Reader.ReadAt($raw.Length,1).Length -eq 0)
 $held.Writer.CloseOriginal();Assert-Import ($held.Writer.CloseReturned -and $held.Writer.CloseSucceeded)
 Write-ColdReply $Owner $Phase @{nativeObservation=[ordered]@{bytes=$held.Bytes;sha256=$held.Sha256}}
 [long]$offset=0;$hash=[Security.Cryptography.SHA256]::Create()
 try{
  while($offset -lt $held.Bytes){
   Assert-Import ($Owner.Deadline.Elapsed.TotalHours -lt 2)
   $bytes=$held.Reader.ReadAt($offset,[int][Math]::Min(65536,[double]($held.Bytes-$offset)))
   Assert-Import ($bytes.Length -gt 0 -and $bytes.Length -le 65536)
   [void]$hash.TransformBlock($bytes,0,$bytes.Length,$null,0)
   $prefix=Write-ColdU64 ([uint64]$offset);$payload=[byte[]]::new(8+$bytes.Length)
   [Array]::Copy($prefix,0,$payload,0,8);[Array]::Copy($bytes,0,$payload,8,$bytes.Length)
   Write-ColdPacket $Owner 5 $payload;$offset+=$bytes.Length
  }
  [void]$hash.TransformFinalBlock([byte[]]::new(0),0,0)
  Assert-Import (([BitConverter]::ToString($hash.Hash)).Replace('-','').ToLowerInvariant() -ceq $held.Sha256 -and
   $held.Reader.ReadAt($offset,1).Length -eq 0)
 }finally{$hash.Dispose()}
 Assert-ImportNativeFile $held.Reader $held.Native $path
 Write-ColdPacket $Owner 6 (ConvertTo-ColdBytes ([ordered]@{sequence=$sequence;bytes=$held.Bytes.ToString([Globalization.CultureInfo]::InvariantCulture);sha256=$held.Sha256}))
 $held.Sent=$true
 # Read FD remains original and live until final native observation settlement.
 # A deadline, failed write, unknown close or downstream callback never disposes it.
}

function Open-ColdDefinitionFile($Owner,[string]$Path,[string]$ExpectedSha,[string]$Slot){
 Assert-ColdDigest $ExpectedSha
 Assert-Import (@('ColdPolicyFile','ProtectFile','ImporterFile') -ccontains $Slot -and
  $Path.StartsWith('C:\ProgramData\GAIA\Recovery\',[StringComparison]::OrdinalIgnoreCase))
 $held=[pscustomobject]@{Path=$Path;Slot=$Slot;File=[GaiaOriginalImportFile]::new();Native=$null;Bytes=[long]0;Sha256=$ExpectedSha}
 $Owner.ColdDefinitionFiles.Add($held);$Owner.$Slot=$held.File
 $held.File.Open($Path,$false);$held.Native=Get-ImportNativeTuple $held.File
 $held.Bytes=Get-ColdFileLength $held.File
 Assert-Import ($held.Bytes -gt 0 -and $held.Bytes -le 262144)
 $raw=[byte[]]::new([int]$held.Bytes);[long]$offset=0
 while($offset -lt $held.Bytes){
  $part=$held.File.ReadAt($offset,[int][Math]::Min(65536,[double]($held.Bytes-$offset)))
  Assert-Import ($part.Length -gt 0);[Array]::Copy($part,0,$raw,[int]$offset,$part.Length);$offset+=$part.Length
 }
 Assert-Import ($held.File.ReadAt($offset,1).Length -eq 0 -and (Get-ImportSha $raw) -ceq $ExpectedSha)
 Assert-ImportNativeFile $held.File $held.Native $Path
 return ,$raw
}

function Open-ColdDefinitions($Owner){
 $identity=[Security.Principal.WindowsIdentity]::GetCurrent();$Owner.PrincipalSid=$identity.User.Value
 Assert-Import ([Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))
 Initialize-ImportNative
 $root='C:\ProgramData\GAIA\Recovery'
 Assert-Import ([IO.Path]::GetFullPath($PSCommandPath).Equals($root+'\Write-HyperVRecoveryImport.ps1',[StringComparison]::OrdinalIgnoreCase))
 $Owner.PolicyBytes=Open-ColdDefinitionFile $Owner ($root+'\cold-hyperv-native-policy.json') $Owner.ColdHeader.coldNativePolicySha256 'ColdPolicyFile'
 $Owner.ColdPolicy=Read-ColdJson $Owner.PolicyBytes $null
 $Owner.ProtectBytes=Open-ColdDefinitionFile $Owner ($root+'\Protect-HyperVRecoveryDeployment.ps1') $Owner.ColdHeader.protectScriptSha256 'ProtectFile'
 [void](Open-ColdDefinitionFile $Owner $PSCommandPath $Owner.ColdHeader.importerSha256 'ImporterFile')
 return [scriptblock]::Create([Text.UTF8Encoding]::new($false,$true).GetString($Owner.ProtectBytes))
}

function Assert-ColdDefinitions($Owner){
 Assert-Import ($Owner.ColdDefinitionFiles.Count -eq 3)
 foreach($held in $Owner.ColdDefinitionFiles){
  Assert-HyperVRecoveryProtectedPath $held.Path $Owner.PrincipalSid
  Assert-ImportNativeFile $held.File $held.Native $held.Path
  $hash=[Security.Cryptography.SHA256]::Create();[long]$offset=0
  try{
   while($offset -lt $held.Bytes){$bytes=$held.File.ReadAt($offset,[int][Math]::Min(65536,[double]($held.Bytes-$offset)))
    Assert-Import ($bytes.Length -gt 0);[void]$hash.TransformBlock($bytes,0,$bytes.Length,$null,0);$offset+=$bytes.Length}
   [void]$hash.TransformFinalBlock([byte[]]::new(0),0,0)
   Assert-Import ($held.File.ReadAt($offset,1).Length -eq 0 -and
    ([BitConverter]::ToString($hash.Hash)).Replace('-','').ToLowerInvariant() -ceq $held.Sha256)
  }finally{$hash.Dispose()}
 }
}

function Assert-ColdParent($Owner){
 $h=$Owner.ColdHeader;$held=$Owner.ColdParent;Assert-Import ($null -ne $held -and [object]::ReferenceEquals($held.Expected,$h.parent))
 $info=$held.Native.Read();Assert-Import (($info.Attributes -band 0x410) -eq 0x10 -and $info.Links -gt 0)
 $birth=[DateTime]::FromFileTimeUtc([long]([uint64]$info.CreationHigh*4294967296+$info.CreationLow)).ToString('yyyy-MM-ddTHH:mm:ss.fffffffZ',[Globalization.CultureInfo]::InvariantCulture)
 Assert-Import ($info.Volume.ToString('x8') -ceq $h.parent.volume -and ($info.FileHigh.ToString('x8')+$info.FileLow.ToString('x8')) -ceq $h.parent.fileId -and $birth -ceq $h.parent.created)
 Assert-Import ($held.Native.CurrentPath().Substring(4).Equals($h.parent.path,[StringComparison]::OrdinalIgnoreCase))
 $acl=Get-HyperVRestoreParentAcl $h.parent.path $Owner.PrincipalSid
 Assert-Import ($acl -ceq $held.Acl -and (Get-ImportSha ([Text.Encoding]::UTF8.GetBytes($acl))) -ceq $Owner.ColdPolicy.parentAclSha256)
}

function New-ColdDirectory($Owner,[string]$Relative){
 Assert-ColdParent $Owner;Assert-ColdRelativeName $Relative;$path=$Owner.ColdHeader.parent.path+'\'+$Relative.Replace('/','\')
 $row=[pscustomobject]@{Path=$path;Native=$null;CreateEntered=$true;CreateReturned=$false};$Owner.Directories.Add($row)
 [GaiaOriginalImportFile]::CreateDirectoryOriginal($path);$row.CreateReturned=$true
 $security=[Security.AccessControl.DirectorySecurity]::new();$security.SetAccessRuleProtection($true,$false)
 $principal=[Security.Principal.SecurityIdentifier]::new($Owner.PrincipalSid);$security.SetOwner($principal)
 foreach($sid in @($Owner.PrincipalSid,'S-1-5-18','S-1-5-32-544')){$security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
  [Security.Principal.SecurityIdentifier]::new($sid),[Security.AccessControl.FileSystemRights]::FullControl,
  [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit,
  [Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))}
 [IO.Directory]::SetAccessControl($path,$security);$row.Native=[GaiaHyperVRestoreDirectory]::new();$row.Native.Open($path)
 [void](Get-HyperVRestoreParentAcl $path $Owner.PrincipalSid);return $row
}



function Get-ColdFileDescriptor($Owner,$Row){
 Assert-Import ($Row.Authenticated -and $null -ne $Row.Relative -and $null -ne $Row.Native)
 Assert-ColdRelativeName $Row.Relative
 # Bytes/hash are the authenticated initial observation. Once a clean VM has
 # legitimately opened a working disk, current identity/attachment assertions
 # replace raw byte stability for that working leg; immutable sources still
 # receive complete byte/hash/EOF checks at every export boundary.
 return [ordered]@{volume=$Row.Native.volume;fileId=$Row.Native.fileId;created=$Row.Native.created;
  relativePath=$Row.Relative;sha256=$Row.Sha256;bytes=$Row.Bytes}
}







function Initialize-ColdPipeNative {
 if('GaiaOriginalColdPipe' -as [type]){return}
 Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
public sealed class GaiaOriginalColdPipe {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern bool WaitNamedPipeW(string path,uint timeout);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern IntPtr CreateFileW(string path,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool ReadFile(IntPtr handle,byte[] bytes,uint count,out uint actual,IntPtr overlapped);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool WriteFile(IntPtr handle,byte[] bytes,uint count,out uint actual,IntPtr overlapped);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetNamedPipeServerProcessId(IntPtr handle,out uint processId);
 [DllImport("advapi32.dll",SetLastError=true)] static extern bool GetKernelObjectSecurity(IntPtr handle,uint information,[Out]byte[] buffer,uint length,out uint needed);
 [DllImport("advapi32.dll")] static extern uint SetSecurityInfo(IntPtr handle,int objectType,uint information,IntPtr owner,IntPtr group,byte[] dacl,IntPtr sacl);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
 public IntPtr Handle=IntPtr.Zero;
 public bool WaitEntered,WaitReturned,WaitSucceeded,OpenEntered,OpenReturned;
 public bool AclEntered,AclReturned,AclSucceeded,CloseEntered,CloseReturned,CloseSucceeded;
 public uint ServerProcessId,AclResult;public byte[] OriginalSecurity,ProtectedSecurity,OriginalDaclBytes;public Exception First;
 Exception Error(string stage){var error=new Win32Exception(Marshal.GetLastWin32Error(),stage);if(First==null)First=error;return error;}
 void Live(){if(!OpenReturned||CloseEntered||Handle==IntPtr.Zero||Handle==new IntPtr(-1))throw new InvalidOperationException("ORIGINAL_PIPE_UNAVAILABLE");}
 public void Open(string path,uint timeout) {
  if(WaitEntered||OpenEntered||timeout==0||timeout>30000)throw new InvalidOperationException("ORIGINAL_PIPE_CONNECT_ONCE");
  WaitEntered=true;WaitSucceeded=WaitNamedPipeW(path,timeout);WaitReturned=true;
  if(!WaitSucceeded)throw Error("ORIGINAL_PIPE_WAIT_REFUSED");
  OpenEntered=true;Handle=CreateFileW(path,0xC0060080,0,IntPtr.Zero,3,0,IntPtr.Zero);OpenReturned=true;
  if(Handle==IntPtr.Zero||Handle==new IntPtr(-1))throw Error("ORIGINAL_PIPE_OPEN_REFUSED");
  uint pid;if(!GetNamedPipeServerProcessId(Handle,out pid)||pid==0)throw Error("ORIGINAL_PIPE_SERVER_REFUSED");ServerProcessId=pid;
 }
 public byte[] ReadSecurity() {
  Live();var buffer=new byte[65536];uint needed;
  if(!GetKernelObjectSecurity(Handle,5,buffer,(uint)buffer.Length,out needed)||needed==0||needed>buffer.Length)throw Error("ORIGINAL_PIPE_SECURITY_REFUSED");
  Array.Resize(ref buffer,(int)needed);return buffer;
 }
 public void Protect(string principal) {
  Live();if(AclEntered)throw new InvalidOperationException("ORIGINAL_PIPE_ACL_ONCE");
  OriginalSecurity=ReadSecurity();var original=new RawSecurityDescriptor(OriginalSecurity,0);
  SecurityIdentifier system=new SecurityIdentifier("S-1-5-18"),admins=new SecurityIdentifier("S-1-5-32-544"),user=new SecurityIdentifier(principal);
  if(!(original.Owner.Equals(system)||original.Owner.Equals(admins)||original.Owner.Equals(user)))throw new InvalidOperationException("ORIGINAL_PIPE_OWNER_REFUSED");
  var acl=new RawAcl(2,3);int index=0;
  foreach(var sid in new[]{user,system,admins})acl.InsertAce(index++,new CommonAce(AceFlags.None,AceQualifier.AccessAllowed,0x001F01FF,sid,false,null));
  var descriptor=new RawSecurityDescriptor(ControlFlags.SelfRelative|ControlFlags.DiscretionaryAclPresent|ControlFlags.DiscretionaryAclProtected,
    original.Owner,original.Group,null,acl);var bytes=new byte[descriptor.BinaryLength];descriptor.GetBinaryForm(bytes,0);ProtectedSecurity=bytes;
  var daclBytes=new byte[acl.BinaryLength];acl.GetBinaryForm(daclBytes,0);OriginalDaclBytes=daclBytes;
  AclEntered=true;AclResult=SetSecurityInfo(Handle,6,0x80000004,IntPtr.Zero,IntPtr.Zero,daclBytes,IntPtr.Zero);AclReturned=true;AclSucceeded=AclResult==0;
  if(!AclSucceeded){var error=new Win32Exception((int)AclResult,"ORIGINAL_PIPE_ACL_REFUSED");if(First==null)First=error;throw error;}AssertProtected(principal);
 }
 public void AssertProtected(string principal) {
  Live();if(!AclReturned||!AclSucceeded)throw new InvalidOperationException("ORIGINAL_PIPE_ACL_ACK_REQUIRED");
  var descriptor=new RawSecurityDescriptor(ReadSecurity(),0);
  if((descriptor.ControlFlags&ControlFlags.DiscretionaryAclProtected)==0||descriptor.DiscretionaryAcl==null||descriptor.DiscretionaryAcl.Count!=3)
   throw new InvalidOperationException("ORIGINAL_PIPE_DACL_REFUSED");
  var allowed=new System.Collections.Generic.HashSet<string>(StringComparer.Ordinal){principal,"S-1-5-18","S-1-5-32-544"};
  foreach(GenericAce entry in descriptor.DiscretionaryAcl){var ace=entry as CommonAce;
   if(ace==null||ace.AceFlags!=AceFlags.None||ace.AceQualifier!=AceQualifier.AccessAllowed||ace.AccessMask!=0x001F01FF||!allowed.Remove(ace.SecurityIdentifier.Value))
    throw new InvalidOperationException("ORIGINAL_PIPE_DACL_MEMBERSHIP_REFUSED");}
  if(allowed.Count!=0)throw new InvalidOperationException("ORIGINAL_PIPE_DACL_INCOMPLETE");
  uint pid;if(!GetNamedPipeServerProcessId(Handle,out pid)||pid!=ServerProcessId)throw Error("ORIGINAL_PIPE_SERVER_CHANGED");
 }
 public byte[] Read(int maximum) {
  Live();if(maximum<=0||maximum>1048576)throw new InvalidOperationException("ORIGINAL_PIPE_READ_BOUND");var buffer=new byte[maximum];uint count;
  if(!ReadFile(Handle,buffer,(uint)maximum,out count,IntPtr.Zero))throw Error("ORIGINAL_PIPE_READ_REFUSED");
  if(count==0)throw new InvalidOperationException("ORIGINAL_PIPE_EARLY_EOF");Array.Resize(ref buffer,(int)count);return buffer;
 }
 public void Write(byte[] bytes) {
  Live();if(bytes.Length==0||bytes.Length>1048580)throw new InvalidOperationException("ORIGINAL_PIPE_WRITE_BOUND");uint count;
  if(!WriteFile(Handle,bytes,(uint)bytes.Length,out count,IntPtr.Zero)||count!=bytes.Length)throw Error("ORIGINAL_PIPE_WRITE_REFUSED");
 }
 public void CloseOriginal() {
  Live();if(CloseEntered)throw new InvalidOperationException("ORIGINAL_PIPE_CLOSE_NO_REPLAY");CloseEntered=true;
  bool result=CloseHandle(Handle);CloseReturned=true;CloseSucceeded=result;if(!result)throw Error("ORIGINAL_PIPE_CLOSE_REFUSED");
  // Raw original pointer is retained as provenance. No SafeHandle finalizer or
  // second Dispose can re-close a failed or unacknowledged original native call.
 }
}
'@ -ErrorAction Stop | Out-Null
}

function Open-ColdOriginalPipe($Owner){
 Assert-Import (-not $Owner.ColdPipeOpenEntered -and $null -eq $Owner.ColdPipe)
 [void](Observe-ColdOriginalVm $Owner 'Running')
 $port=@(Get-VMComPort -VM $Owner.ColdVm -Number 1 -ErrorAction Stop);Assert-Import ($port.Count -eq 1)
 $expected='\\.\pipe\gaia-cold-'+$Owner.ColdHeader.operationId+'-'+$('Q')
 Assert-Import ($port[0].Path -ceq $expected)
 $system=@(Get-CimInstance -Namespace root/virtualization/v2 -ClassName Msvm_ComputerSystem -Filter ("Name='"+$Owner.ColdVm.Id.ToString('D')+"'") -ErrorAction Stop)
 Assert-Import ($system.Count -eq 1 -and $system[0].ProcessID -is [uint32] -and $system[0].ProcessID -gt 0);$Owner.Observations.Add($system[0])
 Initialize-ColdPipeNative;$Owner.ColdPipe=[GaiaOriginalColdPipe]::new();$Owner.ColdPipeOpenEntered=$true
 $Owner.ColdPipe.Open($expected,30000);$Owner.ColdPipeOpenReturned=$true
 Assert-Import ($Owner.ColdPipe.ServerProcessId -eq $system[0].ProcessID)
 $Owner.ColdPipe.Protect($Owner.PrincipalSid);$Owner.ColdPipe.AssertProtected($Owner.PrincipalSid)
}

function Get-ColdFileLength($File){
 $info=$File.ReadInfo();Assert-Import (($info.Attributes -band 0x410) -eq 0 -and $info.Links -eq 1)
 return [long]([uint64]$info.SizeHigh*4294967296+$info.SizeLow)
}

function Assert-ColdInteger($Value,[long]$Minimum,[long]$Maximum){
 Assert-Import (($Value -is [int] -or $Value -is [long] -or $Value -is [uint32] -or $Value -is [uint64]) -and
  $Value -ge $Minimum -and $Value -le $Maximum)
}

function Assert-ColdSpace($Owner,[long]$NewBytes){
 Assert-ColdParent $Owner;Assert-Import ($NewBytes -ge 0 -and $NewBytes -le 1099511627776)
 $volumes=@(Get-Volume -FilePath $Owner.ColdHeader.parent.path -ErrorAction Stop);Assert-Import ($volumes.Count -eq 1)
 $volume=$volumes[0];$Owner.Observations.Add($volume)
 $required=[Math]::Max([double]64424509440,[double]$NewBytes+1073741824)
 Assert-Import ($volume.SizeRemaining -ge $required -and $volume.HealthStatus.ToString() -ceq 'Healthy' -and $volume.FileSystemType.ToString() -ceq 'NTFS')
 $system=@(Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop);Assert-Import ($system.Count -eq 1)
 $Owner.Observations.Add($system[0]);Assert-Import ($system[0].SystemDrive -cmatch '^[A-Za-z]:$')
 $boot=@(Get-Volume -DriveLetter $system[0].SystemDrive[0] -ErrorAction Stop);Assert-Import ($boot.Count -eq 1 -and $boot[0].SizeRemaining -ge 8589934592)
 $Owner.Observations.Add($boot[0])
}

function Assert-ColdHostResources($Owner){
 $runtime=$Owner.ColdHeader.runtime
 Assert-ColdInteger $runtime.memoryBytes 4294967296 1099511627776;Assert-ColdInteger $runtime.cpuCount 2 64
 $system=@(Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop)
 $computer=@(Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop)
 Assert-Import ($system.Count -eq 1 -and $computer.Count -eq 1)
 $Owner.Observations.Add($system[0]);$Owner.Observations.Add($computer[0])
 Assert-Import ([uint64]$system[0].FreePhysicalMemory*1024 -ge [uint64]$runtime.memoryBytes+4294967296 -and
  $computer[0].NumberOfLogicalProcessors -ge $runtime.cpuCount)
 Assert-ColdSpace $Owner 0
}

function Assert-ColdFileBytes($Owner,$Row){
 Assert-ColdParent $Owner;Assert-ImportNativeFile $Row.Reader $Row.Native $Row.Path
 Assert-Import ((Get-ColdFileLength $Row.Reader) -eq $Row.Bytes)
 $hash=[Security.Cryptography.SHA256]::Create();[long]$offset=0
 try{
  while($offset -lt $Row.Bytes){
   Assert-Import ($Owner.Deadline.Elapsed.TotalHours -lt 2)
   $bytes=$Row.Reader.ReadAt($offset,[int][Math]::Min(65536,[double]($Row.Bytes-$offset)))
   Assert-Import ($bytes.Length -gt 0);[void]$hash.TransformBlock($bytes,0,$bytes.Length,$null,0);$offset+=$bytes.Length
  }
  [void]$hash.TransformFinalBlock([byte[]]::new(0),0,0)
  Assert-Import ($Row.Reader.ReadAt($offset,1).Length -eq 0 -and
   ([BitConverter]::ToString($hash.Hash)).Replace('-','').ToLowerInvariant() -ceq $Row.Sha256)
 }finally{$hash.Dispose()}
 Assert-ImportNativeFile $Row.Reader $Row.Native $Row.Path
 Assert-Import ((Get-ColdFileLength $Row.Reader) -eq $Row.Bytes)
}

function New-ColdFileRow($Owner,[string]$Relative,[int]$Ordinal,[long]$Bytes,[string]$Sha256){
 Assert-ColdParent $Owner;Assert-ColdRelativeName $Relative
 Assert-Import ($Ordinal -ge 0 -and $Ordinal -lt 256 -and $Bytes -gt 0 -and $Bytes -le 1099511627776 -and $Sha256 -cmatch '^[0-9a-f]{64}$')
 Assert-ColdSpace $Owner $Bytes
 $path=$Owner.ColdHeader.parent.path+'\'+$Relative.Replace('/','\')
 # Retain the real native object BEFORE its original open. Neither a thrown
 # open nor an unknown close can discard this record or trigger another call.
 $row=[pscustomobject]@{Ordinal=$Ordinal;Path=$path;Relative=$Relative;Bytes=$Bytes;Sha256=$Sha256;
  Writer=[GaiaOriginalImportFile]::new();Reader=$null;Native=$null;Authenticated=$false;ReadOpenEntered=$false;ReadOpenReturned=$false}
 $Owner.ColdFiles.Add($row);$row.Writer.Open($path,$true);$row.Native=Get-ImportNativeTuple $row.Writer
 Assert-Import ((Get-ColdFileLength $row.Writer) -eq 0);return $row
}

function Complete-ColdFile($Owner,$Row){
 $Row.Writer.Flush();Assert-ImportNativeFile $Row.Writer $Row.Native $Row.Path
 Assert-Import ((Get-ColdFileLength $Row.Writer) -eq $Row.Bytes)
 $Row.Reader=[GaiaOriginalImportFile]::new();$Row.ReadOpenEntered=$true
 $Row.Reader.Open($Row.Path,$false);$Row.ReadOpenReturned=$true
 Assert-ImportNativeFile $Row.Reader $Row.Native $Row.Path
 # A successful hash is not a close acknowledgement. Keep both originals
 # until the one writer close positively returns, then retain the reader.
 Assert-ColdFileBytes $Owner $Row
 $Row.Writer.CloseOriginal();Assert-Import ($Row.Writer.CloseEntered -and $Row.Writer.CloseReturned -and $Row.Writer.CloseSucceeded)
 Assert-ColdFileBytes $Owner $Row;$Row.Authenticated=$true
}

function Receive-ColdInputFiles($Owner){
 Assert-Import ($Owner.ColdPhase -ceq 'initial' -and $Owner.ColdFiles.Count -eq 0)
 $specs=@($Owner.ColdHeader.files);Assert-Import ($specs.Count -gt 0 -and $specs.Count -le 256)
 [void](New-ColdDirectory $Owner 'inputs');[long]$total=0
 for($ordinal=0;$ordinal -lt $specs.Count;$ordinal++){
  $spec=$specs[$ordinal];Assert-Import (@($spec.PSObject.Properties.Name).Count -eq 3 -and
   @($spec.PSObject.Properties.Name) -ccontains 'ordinal' -and @($spec.PSObject.Properties.Name) -ccontains 'bytes' -and
   @($spec.PSObject.Properties.Name) -ccontains 'sha256' -and $spec.ordinal -eq $ordinal)
  Assert-ColdInteger $spec.ordinal 0 255;Assert-ColdInteger $spec.bytes 1 1099511627776
  $total+=[long]$spec.bytes;Assert-Import ($total -le 1099511627776)
  $suffix='.vhd';if($Owner.ColdHeader.sourceDisks[$ordinal].format -ceq 'VHDX'){$suffix='.vhdx'}
  $relative='inputs/input-'+$ordinal.ToString('D5',[Globalization.CultureInfo]::InvariantCulture)+$suffix
  $row=New-ColdFileRow $Owner $relative $ordinal ([long]$spec.bytes) $spec.sha256
  [long]$offset=0;$hash=[Security.Cryptography.SHA256]::Create()
  try{
   while($offset -lt $row.Bytes){
    Assert-Import ($Owner.Deadline.Elapsed.TotalHours -lt 2)
    $packet=Read-ColdPacket $Owner;Assert-Import ($packet.Tag -eq 2 -and $packet.Body.Length -ge 13 -and $packet.Body.Length -le 65548)
    Assert-Import ((Read-ColdU32 $packet.Body) -eq $ordinal)
    [uint64]$at=0;for($i=4;$i -lt 12;$i++){$at=$at*256+$packet.Body[$i]};Assert-Import ($at -eq [uint64]$offset)
    $count=$packet.Body.Length-12;Assert-Import ($offset+$count -le $row.Bytes)
    $bytes=[byte[]]::new($count);[Array]::Copy($packet.Body,12,$bytes,0,$count)
    $row.Writer.Write($bytes);[void]$hash.TransformBlock($bytes,0,$count,$null,0);$offset+=$count;$Owner.ColdInputBytes+=$count
   }
   [void]$hash.TransformFinalBlock([byte[]]::new(0),0,0)
   Assert-Import (([BitConverter]::ToString($hash.Hash)).Replace('-','').ToLowerInvariant() -ceq $row.Sha256)
  }finally{$hash.Dispose()}
  $end=Read-ColdPacket $Owner;Assert-Import ($end.Tag -eq 3)
  $declared=Read-ColdJson $end.Body @('ordinal','bytes','sha256')
  Assert-Import ($declared.ordinal -eq $ordinal -and $declared.bytes -ceq $row.Bytes.ToString([Globalization.CultureInfo]::InvariantCulture) -and $declared.sha256 -ceq $row.Sha256)
  Complete-ColdFile $Owner $row
 }
 Assert-Import ($Owner.ColdInputBytes -eq $total);$Owner.ColdPhase='staged';Write-ColdReply $Owner 'staged' @{}
}

function Copy-ColdOriginalFile($Owner,$Source,[string]$Relative,[string]$Role){
 Assert-Import ($Source.Authenticated -and @('observation-working','engine-working','import-working','clean-os','recipient-effective') -ccontains $Role)
 if($Role -ceq 'recipient-effective'){Assert-Import ($Owner.ColdHeader.purpose -ceq 'target-R')}
 Assert-ColdFileBytes $Owner $Source
 $copy=New-ColdFileRow $Owner $Relative $Source.Ordinal $Source.Bytes $Source.Sha256
 [long]$at=0
 while($at -lt $Source.Bytes){
  Assert-Import ($Owner.Deadline.Elapsed.TotalHours -lt 2)
  $bytes=$Source.Reader.ReadAt($at,[int][Math]::Min(65536,[double]($Source.Bytes-$at)))
  Assert-Import ($bytes.Length -gt 0);$copy.Writer.Write($bytes);$at+=$bytes.Length
 }
 Assert-Import ($Source.Reader.ReadAt($at,1).Length -eq 0);Complete-ColdFile $Owner $copy
 Assert-ColdFileBytes $Owner $Source
 Assert-Import (-not ($copy.Native.volume -ceq $Source.Native.volume -and $copy.Native.fileId -ceq $Source.Native.fileId))
 $leg=[pscustomobject]@{Role=$Role;Source=$Source;Copy=$copy;Before=Get-ImportNativeTuple $copy.Reader;
  AuthenticatedSha256=$Source.Sha256;AuthenticatedBytes=$Source.Bytes;ResetEntered=$false;ResetReturned=$false;ResetEvidence=$null;
  BeforeVhd=$null;AfterVhd=$null;ResetReadCloseEntered=$false;ResetReadCloseReturned=$false}
 $Owner.ColdWorking.Add($leg);return $leg
}

function Write-ColdU64([uint64]$Value){
 $bytes=[byte[]]::new(8);for($i=7;$i -ge 0;$i--){$bytes[$i]=[byte]($Value -band 255);$Value=$Value -shr 8};return ,$bytes
}

function New-ColdJobAttempt($Owner,[string]$Kind){
 Assert-Import (@('start-vm','copy-file','import-vm','shutdown-vm') -ccontains $Kind)
 $attempt=[pscustomobject]@{Kind=$Kind;Vm=$Owner.ColdVm;Entered=$true;Returned=$false;Actual=$null;
  Jobs=[Collections.Generic.List[object]]::new();PendingJob=$null;Results=[Collections.Generic.List[object]]::new();Terminal=$false;Source=$null;Report=$null}
 $Owner.ColdJobAttempts.Add($attempt);return $attempt
}

function Observe-ColdOriginalVm($Owner,[string]$State){
 Assert-Import (@('Off','Running') -ccontains $State -and $Owner.ColdVm -is [Microsoft.HyperV.PowerShell.VirtualMachine])
 $observed=@(Get-VM -Id $Owner.ColdVm.Id -ErrorAction Stop);Assert-Import ($observed.Count -eq 1)
 $current=$observed[0];$Owner.Observations.Add($current)
 Assert-Import ($current -is [Microsoft.HyperV.PowerShell.VirtualMachine] -and $current.Id -eq $Owner.ColdVm.Id -and
  $current.Name -ceq $Owner.ColdVm.Name -and $current.CreationTime -eq $Owner.ColdVm.CreationTime -and $current.State.ToString() -ceq $State)
 $configuration=Get-HyperVRecoveryCurrentSettings $Owner.ColdVm;$Owner.Observations.Add($configuration)
 if($null -eq $Owner.ColdConfiguration){$Owner.ColdConfiguration=$configuration}
 else{Assert-Import ($configuration.ConfigurationID -ceq $Owner.ColdConfiguration.ConfigurationID -and
  $configuration.CreationTime -eq $Owner.ColdConfiguration.CreationTime)}
 # This is current corroboration of the one already retained New-VM result.
 # It does not replace/adopt that original object by ID or cached State.
 return $current
}

function Observe-ColdOriginalJob($Owner,$Attempt){
 Assert-Import ($Attempt.Returned -and $null -ne $Attempt.Actual -and
  (($Attempt.Kind -ceq 'import-vm' -and $null -eq $Attempt.Vm -and $null -ne $Attempt.Source -and $null -ne $Attempt.Report) -or
   ($Attempt.Vm -is [Microsoft.HyperV.PowerShell.VirtualMachine] -and [object]::ReferenceEquals($Attempt.Vm,$Owner.ColdVm))) -and
  @($Owner.ColdJobAttempts|Where-Object{[object]::ReferenceEquals($_,$Attempt)}).Count -eq 1)
 $terminal=$true
 for($index=0;$index -lt $Attempt.Jobs.Count;$index++){
  $held=$Attempt.Jobs[$index];$job=$held.Original
  Assert-Import ([object]::ReferenceEquals($job.ChildJobs,$held.Children) -and [object]::ReferenceEquals($job.Finished,$held.Finished))
  Assert-Import ($held.Children.Count -le 64 -and $held.Children.Count -ge $held.ChildReferences.Count)
  for($childIndex=0;$childIndex -lt $held.Children.Count;$childIndex++){
   $child=$held.Children[$childIndex];[void](Register-HyperVRecoveryOriginalJob $Attempt $child $job)
   if($childIndex -lt $held.ChildReferences.Count){Assert-Import ([object]::ReferenceEquals($child,$held.ChildReferences[$childIndex]))}
   else{Assert-Import (-not $held.Terminal);$held.ChildReferences.Add($child)}
  }
  $state=$job.JobStateInfo;$held.State=$state
  Assert-Import ($null -eq $state.Reason -and @('NotStarted','Running','Completed') -ccontains $state.State.ToString())
  $closed=$true
  foreach($stream in $held.Streams){
   if($stream.Name -cne 'Output'){if(-not (Observe-HyperVRecoveryOriginalJobStream $stream $job)){$closed=$false};continue}
   Assert-Import ([object]::ReferenceEquals($job.Output,$stream.Original))
   $count=$stream.Original.Count;$open=$stream.Original.IsOpen
   $maximum=0;if(@('start-vm','import-vm') -ccontains $Attempt.Kind){$maximum=1}
   Assert-Import ($count -is [int] -and $count -ge $stream.LastCount -and $count -le $maximum -and $open -is [bool])
   for($item=0;$item -lt $count;$item++){
    $record=$stream.Original[$item]
    if($item -lt $stream.Records.Count){Assert-Import ([object]::ReferenceEquals($record,$stream.Records[$item]))}
    else{
     $stream.PendingRecord=$record;Assert-Import ($null -eq $stream.Terminal)
     $vm=$record.PSObject.BaseObject
     Assert-Import ($vm -is [Microsoft.HyperV.PowerShell.VirtualMachine])
     if($Attempt.Kind -ceq 'start-vm'){Assert-Import ($vm.Id -eq $Attempt.Vm.Id)}
     else{
      Assert-Import ($Attempt.Kind -ceq 'import-vm' -and $vm.Id.ToString('D').ToLowerInvariant() -cne $Attempt.Source.id -and
       @($Owner.ColdRegistered|Where-Object{$_.Id -eq $vm.Id}).Count -eq 0 -and
       @($Owner.ColdImported|Where-Object{$_.Vm.Id -eq $vm.Id}).Count -eq 0)
      Assert-ImportOffUnbound $vm
     }
     # Output is retained as an observation; it never replaces the original
     # actual VM object supplied to the one Start-VM invocation.
     if(-not @($Attempt.Results|Where-Object{[object]::ReferenceEquals($_,$vm)}).Count){$Attempt.Results.Add($vm)}
     $stream.Records.Add($record);$stream.PendingRecord=$null
    }
   }
   if($null -ne $stream.Terminal){Assert-Import (-not $open -and $count -eq $stream.Terminal.Count)}
   if($open){$closed=$false};$stream.LastCount=$count
  }
  $done=$state.State.ToString() -ceq 'Completed' -and $held.Finished.WaitOne(0) -and $closed
  if($held.Terminal){Assert-Import $done}
  if($done){foreach($stream in $held.Streams){
   if($stream.Name -ceq 'Output'){if($null -eq $stream.Terminal){$stream.Terminal=[pscustomobject]@{Count=$stream.LastCount}}}
   else{Save-HyperVRecoveryTerminalJobStream $stream}
  }}
  $held.Terminal=$done;if(-not $done){$terminal=$false}
 }
 Assert-Import ($Attempt.Jobs.Count -gt 0);$Attempt.Terminal=$terminal;return $terminal
}

function Start-ColdOriginalVm($Owner){
 Assert-Import (-not $Owner.ColdStartEntered)
 $current=Observe-ColdOriginalVm $Owner 'Off';Assert-Import ($current.AutomaticStartAction.ToString() -ceq 'Nothing')
 $nics=@(Get-VMNetworkAdapter -VM $Owner.ColdVm -ErrorAction Stop)
 Assert-Import ($nics.Count -eq 0)
 $attempt=New-ColdJobAttempt $Owner 'start-vm';$Owner.ColdStartEntered=$true
 $attempt.Actual=Start-VM -VM $attempt.Vm -Passthru -AsJob -ErrorAction Stop;$attempt.Returned=$true;$Owner.ColdStartReturned=$true
 $attempt.PendingJob=$attempt.Actual;[void](Register-HyperVRecoveryOriginalJob $attempt $attempt.Actual)
 while(-not (Observe-ColdOriginalJob $Owner $attempt)){
  Assert-Import ($Owner.Deadline.Elapsed.TotalHours -lt 2);[Threading.Thread]::Sleep(200)
 }
 Assert-Import ($attempt.Results.Count -eq 1)
 $actual=@(Get-VM -Id $attempt.Vm.Id -ErrorAction Stop);Assert-Import ($actual.Count -eq 1 -and $actual[0].State.ToString() -ceq 'Running')
 $Owner.Observations.Add($actual[0]);Open-ColdOriginalPipe $Owner
 # The native job and COM opening are positive native facts only. Protocol
 # READY still requires the exact shipped guest bootstrap handshake.
}

function Stop-ColdOriginalQuarantine($Owner){
 Assert-ColdParent $Owner;Assert-ColdModules $Owner
 Assert-Import ($Owner.ColdHeader.purpose -ceq 'source-Q' -and $Owner.ColdConsumerEnd -and
  -not $Owner.ColdCollectorActive -and $Owner.ColdCollectorComplete -and
  -not $Owner.ColdShutdownEntered -and $Owner.ColdObservationCloseEntered)
 [void](Observe-ColdOriginalVm $Owner 'Running')
 $attempt=New-ColdJobAttempt $Owner 'shutdown-vm';$Owner.ColdShutdownEntered=$true
 # Only the SAME newly born clean Q is shut down, after its fixed bootstrap
 # has settled engines/FDs/mounts. No TurnOff/Force/Stop-Job, source VM, retry,
 # timeout disposal, or power change of the normal recipient is available.
 $attempt.Actual=Stop-VM -VM $Owner.ColdVm -AsJob -ErrorAction Stop
 $attempt.Returned=$true;$Owner.ColdShutdownReturned=$true;$attempt.PendingJob=$attempt.Actual
 [void](Register-HyperVRecoveryOriginalJob $attempt $attempt.Actual)
 while(-not (Observe-ColdOriginalJob $Owner $attempt)){
  Assert-Import ($Owner.Deadline.Elapsed.TotalHours -lt 2);[Threading.Thread]::Sleep(200)
 }
 Assert-Import ($attempt.Results.Count -eq 0);[void](Observe-ColdOriginalVm $Owner 'Off')
}

function Assert-ColdCopyRolePurpose([string]$Phase,[string]$Purpose){
 Assert-Import ($Purpose -ceq 'source-Q' -and @('source-runtime','normal-permission','normal-ancestors','normal-execution','normal-receiver','source-execution-phase') -ccontains $Phase)
}





function Copy-ColdOriginalPayloadFile($Owner,[string]$Phase,$Row,[int]$Ordinal){
 Assert-ColdCopyRolePurpose $Phase $Owner.ColdHeader.purpose
 Assert-ColdInteger $Ordinal 0 255
 Assert-Import ((@('source-runtime','normal-permission','normal-ancestors','normal-execution','normal-receiver','source-execution-phase') -ccontains $Phase -or $Owner.ColdHeader.purpose -ceq 'target-R') -and $Owner.ColdVm -is [Microsoft.HyperV.PowerShell.VirtualMachine] -and
  $Owner.ColdGuestReservations.ContainsKey($Phase) -and
  $Row.Authenticated -and (@($Owner.ColdFiles|Where-Object{[object]::ReferenceEquals($_,$Row)}).Count+
   @($Owner.ColdPayloadFiles|Where-Object{[object]::ReferenceEquals($_,$Row)}).Count) -eq 1)
 [void](Observe-ColdOriginalVm $Owner 'Running');$reservation=$Owner.ColdGuestReservations[$Phase]
 $parent='/run/gaia-recovery/incoming/'+$Owner.ColdHeader.operationId+'/'+$Phase
 Assert-Import ($reservation.phase -ceq $Phase -and $reservation.path -ceq $parent -and $reservation.nativeBindingSha256 -ceq $Owner.ColdNative.nativeBindingSha256)
 $destination=$parent+'/file-'+$Ordinal.ToString('D5',[Globalization.CultureInfo]::InvariantCulture)+'.bin'
 Assert-Import ($Owner.ColdCopyTargets.Add($destination));Assert-ColdFileBytes $Owner $Row
 $attempt=New-ColdJobAttempt $Owner 'copy-file'
 # The guest bootstrap has already exclusively created/proved the private
 # parent. No Force/CreateFullPath, fallback transport, arbitrary destination
 # or file retry is permitted. A returned Job is retained before inspection.
 $attempt.Actual=Copy-VMFile -VM $attempt.Vm -SourcePath $Row.Path -DestinationPath $destination -FileSource Host -AsJob -ErrorAction Stop
 $attempt.Returned=$true;$attempt.PendingJob=$attempt.Actual
 [void](Register-HyperVRecoveryOriginalJob $attempt $attempt.Actual)
 while(-not (Observe-ColdOriginalJob $Owner $attempt)){
  Assert-Import ($Owner.Deadline.Elapsed.TotalHours -lt 2);[Threading.Thread]::Sleep(200)
 }
 Assert-Import ($attempt.Results.Count -eq 0);Assert-ColdFileBytes $Owner $Row
 # This proves only original native Job completion. Fixed guest FD/hash/EOF
 # validation is still mandatory before any delivery phase can be accepted.
 return [ordered]@{ordinal=$Ordinal;path=$destination;bytes=$Row.Bytes;sha256=$Row.Sha256}
}

function New-ColdOriginalResetFlushFile {
 # Fixed original native constructor seam only; never a caller-selected factory/path.
 return [GaiaOriginalImportFile]::new()
}

function Flush-ColdOriginalResetFile($Owner,$Leg){
 Assert-ColdParent $Owner
 Assert-Import (@($Owner.ColdWorking|Where-Object{[object]::ReferenceEquals($_,$Leg)}).Count -eq 1 -and
  @('observation-working','engine-working','recipient-effective','import-working','clean-os') -ccontains $Leg.Role -and
  ($Leg.Role -cne 'recipient-effective' -or $Owner.ColdHeader.purpose -ceq 'target-R') -and
  $Leg.Source.Authenticated -and $Leg.Copy.Authenticated -and $Leg.ResetEntered -and $Leg.ResetReturned -and
  $Leg.ResetReadCloseEntered -and $Leg.ResetReadCloseReturned -and $Leg.Copy.Reader.CloseReturned -and $Leg.Copy.Reader.CloseSucceeded -and
  -not ($Leg.Source.Native.volume -ceq $Leg.Copy.Native.volume -and $Leg.Source.Native.fileId -ceq $Leg.Copy.Native.fileId) -and
  $null -eq $Leg.PSObject.Properties['ResetFlushOriginal'])
 Assert-ColdFileBytes $Owner $Leg.Source
 $attempt=[pscustomobject]@{ConstructionEntered=$true;ConstructionReturned=$false;File=$null;OpenEntered=$false;OpenReturned=$false;
  FlushEntered=$false;FlushReturned=$false;CloseEntered=$false;CloseReturned=$false;Complete=$false}
 $Leg|Add-Member -NotePropertyName ResetFlushOriginal -NotePropertyValue $attempt
 $attempt.File=New-ColdOriginalResetFlushFile;$attempt.ConstructionReturned=$true;$Owner.Files.Add($attempt.File)
 $attempt.OpenEntered=$true;$attempt.File.OpenExistingWritable($Leg.Copy.Path);$attempt.OpenReturned=$true
 Assert-ImportNativeFile $attempt.File $Leg.Copy.Native $Leg.Copy.Path
 Assert-Import ((Get-ColdFileLength $attempt.File) -eq $Leg.Copy.Bytes)
 $attempt.FlushEntered=$true;$attempt.File.Flush();$attempt.FlushReturned=$true
 Assert-ImportNativeFile $attempt.File $Leg.Copy.Native $Leg.Copy.Path
 Assert-Import ((Get-ColdFileLength $attempt.File) -eq $Leg.Copy.Bytes)
 $attempt.CloseEntered=$true;$attempt.File.CloseOriginal()
 Assert-Import ($attempt.File.CloseReturned -and $attempt.File.CloseSucceeded);$attempt.CloseReturned=$true
 Assert-ColdFileBytes $Owner $Leg.Source;Assert-ColdParent $Owner
 Assert-Import ($Owner.Deadline.Elapsed.TotalHours -lt 2)
 $attempt.Complete=$true
}

function Reset-ColdWorkingVhd($Owner,$Leg){
 Assert-Import (@($Owner.ColdWorking|Where-Object{[object]::ReferenceEquals($_,$Leg)}).Count -eq 1 -and
  -not $Leg.ResetEntered -and -not $Leg.ResetReadCloseEntered)
 Assert-ColdFileBytes $Owner $Leg.Source;Assert-ColdFileBytes $Owner $Leg.Copy
 $Leg.BeforeVhd=Get-VHD -Path $Leg.Copy.Path -ErrorAction Stop
 Assert-Import ($Leg.BeforeVhd.Path.Equals($Leg.Copy.Path,[StringComparison]::OrdinalIgnoreCase) -and
  [string]::IsNullOrEmpty($Leg.BeforeVhd.ParentPath) -and -not $Leg.BeforeVhd.Attached)
 $beforeGeometry=Get-ImportGeometry $Leg.BeforeVhd;$beforeId=([Guid]$Leg.BeforeVhd.DiskIdentifier).ToString('D').ToLowerInvariant()
 $Leg.ResetReadCloseEntered=$true;$Leg.Copy.Reader.CloseOriginal()
 Assert-Import ($Leg.Copy.Reader.CloseReturned -and $Leg.Copy.Reader.CloseSucceeded);$Leg.ResetReadCloseReturned=$true
 # Only this positively authenticated NEW working file is passed to Set-VHD.
 # Immutable extracted source bytes never enter this mutation API.
 $Leg.ResetEntered=$true;Set-VHD -Path $Leg.Copy.Path -ResetDiskIdentifier -ErrorAction Stop;$Leg.ResetReturned=$true
 Flush-ColdOriginalResetFile $Owner $Leg
 Assert-Import ($Leg.ResetFlushOriginal.Complete)
 $Leg.AfterVhd=Get-VHD -Path $Leg.Copy.Path -ErrorAction Stop
 Assert-Import ($Leg.AfterVhd.Path.Equals($Leg.Copy.Path,[StringComparison]::OrdinalIgnoreCase) -and
  [string]::IsNullOrEmpty($Leg.AfterVhd.ParentPath) -and -not $Leg.AfterVhd.Attached)
 Assert-ImportSameGeometry $beforeGeometry (Get-ImportGeometry $Leg.AfterVhd)
 $afterId=([Guid]$Leg.AfterVhd.DiskIdentifier).ToString('D').ToLowerInvariant();Assert-Import ($afterId -cne $beforeId)
 foreach($other in $Owner.ColdWorking){if(-not [object]::ReferenceEquals($other,$Leg) -and $null -ne $other.ResetEvidence){
  Assert-Import ($other.ResetEvidence.copyIdentifier -cne $afterId)}}
 $reader=[GaiaOriginalImportFile]::new();$Owner.Files.Add($reader);$reader.Open($Leg.Copy.Path,$false)
 Assert-ImportNativeFile $reader $Leg.Copy.Native $Leg.Copy.Path
 $Leg.Copy.Reader=$reader;$Leg.Copy.Bytes=Get-ColdFileLength $reader
 $hash=[Security.Cryptography.SHA256]::Create();[long]$at=0
 try{
  while($at -lt $Leg.Copy.Bytes){Assert-Import ($Owner.Deadline.Elapsed.TotalHours -lt 2)
   $bytes=$reader.ReadAt($at,[int][Math]::Min(65536,[double]($Leg.Copy.Bytes-$at)));Assert-Import ($bytes.Length -gt 0)
   [void]$hash.TransformBlock($bytes,0,$bytes.Length,$null,0);$at+=$bytes.Length}
  [void]$hash.TransformFinalBlock([byte[]]::new(0),0,0);Assert-Import ($reader.ReadAt($at,1).Length -eq 0)
  $Leg.Copy.Sha256=([BitConverter]::ToString($hash.Hash)).Replace('-','').ToLowerInvariant()
 }finally{$hash.Dispose()}
 $Leg.ResetEvidence=[ordered]@{version=1;operationId=$Owner.ColdHeader.operationId;role=$Leg.Role;
  original=$Leg.Source.Native;working=$Leg.Copy.Native;authenticatedSha256=$Leg.AuthenticatedSha256;
  authenticatedBytes=$Leg.AuthenticatedBytes;sourceIdentifier=$beforeId;copyIdentifier=$afterId;
  beforeGeometry=$beforeGeometry;afterGeometry=(Get-ImportGeometry $Leg.AfterVhd);afterSha256=$Leg.Copy.Sha256;afterBytes=$Leg.Copy.Bytes}
 Assert-ColdFileBytes $Owner $Leg.Source;Assert-ColdFileBytes $Owner $Leg.Copy
}

function Open-ColdCleanImage($Owner){
 Assert-ColdParent $Owner;$image=$Owner.ColdHeader.runtime.image
 Assert-Import ($image.hostUuid -ceq $Owner.ColdHeader.hostUuid -and $image.path -is [string] -and
  $image.path.EndsWith('.vhdx',[StringComparison]::OrdinalIgnoreCase) -and $image.sha256 -cmatch '^[0-9a-f]{64}$' -and
  $image.aclSha256 -cmatch '^[0-9a-f]{64}$')
 Assert-ColdInteger $image.bytes 1 1099511627776
 Assert-HyperVRecoveryProtectedPath $image.path $Owner.PrincipalSid
 $row=[pscustomobject]@{Ordinal=0;Path=$image.path;Relative=$null;Bytes=[long]$image.bytes;Sha256=$image.sha256;
  Writer=$null;Reader=[GaiaOriginalImportFile]::new();Native=$null;Authenticated=$false;ReadOpenEntered=$true;ReadOpenReturned=$false}
 $Owner.ColdFiles.Add($row);$row.Reader.Open($row.Path,$false);$row.ReadOpenReturned=$true;$row.Native=Get-ImportNativeTuple $row.Reader
 $info=$row.Reader.ReadInfo();$created=[DateTime]::FromFileTimeUtc([long]([uint64]$info.CreationHigh*4294967296+$info.CreationLow)).ToString('yyyy-MM-ddTHH:mm:ss.fffffffZ',[Globalization.CultureInfo]::InvariantCulture)
 Assert-Import ($row.Native.volume -ceq $image.volume -and $row.Native.fileId -ceq $image.fileId -and $created -ceq $image.created -and
  -not ($row.Native.volume -ceq $Owner.ColdHeader.parent.volume -and $row.Native.fileId -ceq $Owner.ColdHeader.parent.fileId))
 $security=Get-Acl -LiteralPath $image.path -ErrorAction Stop
 $sddl=$security.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::All)
 Assert-Import ((Get-ImportSha ([Text.Encoding]::UTF8.GetBytes($sddl))) -ceq $image.aclSha256)
 Assert-ColdFileBytes $Owner $row;Assert-HyperVRecoveryProtectedPath $image.path $Owner.PrincipalSid
 $row.Authenticated=$true;[void](New-ColdDirectory $Owner 'clean-image')
 $leg=Copy-ColdOriginalFile $Owner $row 'clean-image/clean-os.vhdx' 'clean-os'
 Reset-ColdWorkingVhd $Owner $leg
 return $leg
}

function New-ColdOriginalVm($Owner,$CleanOs){
 Assert-ColdParent $Owner
 Assert-ColdHostResources $Owner
 Assert-Import (-not $Owner.ColdCreateEntered -and $null -eq $Owner.ColdVm -and $CleanOs.Role -ceq 'clean-os' -and
  $CleanOs.ResetReturned -and $null -ne $CleanOs.ResetEvidence -and
  $CleanOs.Copy.Path.EndsWith('.vhdx',[StringComparison]::OrdinalIgnoreCase) -and
  @($Owner.ColdWorking|Where-Object{[object]::ReferenceEquals($_,$CleanOs)}).Count -eq 1)
 $runtime=$Owner.ColdHeader.runtime;Assert-ColdInteger $runtime.memoryBytes 4294967296 1099511627776
 Assert-ColdInteger $runtime.cpuCount 2 64;Assert-Import ($runtime.generation -eq 2 -and $runtime.memoryBytes%1048576 -eq 0)
 Assert-Import ($runtime.image.sha256 -ceq $CleanOs.AuthenticatedSha256 -and $runtime.image.bytes -eq $CleanOs.AuthenticatedBytes)
 Assert-ColdFileBytes $Owner $CleanOs.Copy
 $role='Q';
 $name='gaia-cold-'+$Owner.ColdHeader.operationId+'-'+$role
 $existing=@(Get-VM -ErrorAction Stop);Assert-Import (@($existing|Where-Object{$_.Name -ceq $name}).Count -eq 0)
 foreach($vm in $existing){$Owner.ColdRegistered.Add($vm)}
 $directory=New-ColdDirectory $Owner ('clean-'+$role)
 $pending=[pscustomobject]@{Kind='new-clean-'+$role;Entered=$true;Returned=$false;Actual=$null};$Owner.ColdPending=$pending;$Owner.ColdCreateEntered=$true
 $pending.Actual=New-VM -Name $name -Generation 2 -MemoryStartupBytes ([long]$runtime.memoryBytes) -VHDPath $CleanOs.Copy.Path -Path $directory.Path -ErrorAction Stop
 $pending.Returned=$true;$Owner.ColdCreateReturned=$true;$Owner.ColdVm=$pending.Actual
 $vm=$Owner.ColdVm;Assert-Import ($vm -is [Microsoft.HyperV.PowerShell.VirtualMachine] -and $vm.State.ToString() -ceq 'Off' -and
  @($Owner.ColdRegistered|Where-Object{$_.Id -eq $vm.Id}).Count -eq 0)
 $Owner.ColdPending=$null
 foreach($nic in @(Get-VMNetworkAdapter -VM $vm -ErrorAction Stop)){
  Assert-Import ($nic.VMId -eq $vm.Id -and [string]::IsNullOrEmpty($nic.SwitchName))
  $call=[pscustomobject]@{Actual=$nic;Entered=$true;Returned=$false};$Owner.ColdRemovedNics.Add($call)
  Remove-VMNetworkAdapter -VMNetworkAdapter $nic -ErrorAction Stop;$call.Returned=$true
 }
 $settings=[pscustomobject]@{Vm=$vm;Entered=$true;Returned=$false};$Owner.ColdConfigurationCalls.Add($settings)
 Set-VM -VM $vm -AutomaticStartAction Nothing -AutomaticStopAction ShutDown -CheckpointType Disabled -ErrorAction Stop
 Set-VMMemory -VM $vm -DynamicMemoryEnabled $false -StartupBytes ([long]$runtime.memoryBytes) -ErrorAction Stop
 Set-VMProcessor -VM $vm -Count ([long]$runtime.cpuCount) -ExposeVirtualizationExtensions $false -ErrorAction Stop
 $pipe='\\.\pipe\gaia-cold-'+$Owner.ColdHeader.operationId+'-'+$role
 Set-VMComPort -VM $vm -Number 1 -Path $pipe -ErrorAction Stop;$settings.Returned=$true
 $memory=Get-VMMemory -VM $vm -ErrorAction Stop;$cpu=Get-VMProcessor -VM $vm -ErrorAction Stop
 $Owner.Observations.Add($memory);$Owner.Observations.Add($cpu)
 Assert-Import (-not $memory.DynamicMemoryEnabled -and $memory.Startup -eq $runtime.memoryBytes -and
  $cpu.Count -eq $runtime.cpuCount -and -not $cpu.ExposeVirtualizationExtensions -and @(Get-VMNetworkAdapter -VM $vm -ErrorAction Stop).Count -eq 0)
 $drives=@(Get-VMHardDiskDrive -VM $vm -ErrorAction Stop);Assert-Import ($drives.Count -eq 1 -and
  $drives[0].Path.Equals($CleanOs.Copy.Path,[StringComparison]::OrdinalIgnoreCase) -and $drives[0].ControllerType.ToString() -ceq 'SCSI' -and
  $drives[0].ControllerNumber -eq 0 -and $drives[0].ControllerLocation -eq 0)
 $Owner.Observations.Add($drives[0]);Assert-ColdFileBytes $Owner $CleanOs.Source
 # No start here: source-Q data legs or R management policy must be completed
 # and associated with this actual returned VM before Start-ColdOriginalVm.
}

function Inspect-ColdSourceDisks($Owner){
 Assert-ColdParent $Owner;Assert-ColdModules $Owner
 Assert-Import ($Owner.ColdHeader.purpose -ceq 'source-Q' -and $Owner.ColdPhase -ceq 'staged' -and
  $Owner.ColdMounts.Count -eq 0 -and $null -eq $Owner.ColdSourceInventory)
 $entries=[Collections.Generic.List[object]]::new()
 foreach($disk in @($Owner.ColdHeader.sourceDisks)){
  $ordinal=[int]$disk.ordinal
  $rows=@($Owner.ColdFiles|Where-Object{$_.Ordinal -eq $ordinal})
  Assert-Import ($rows.Count -eq 1 -and $rows[0].Authenticated);$file=$rows[0]
  Assert-ColdFileBytes $Owner $file
  $vhd=Get-VHD -Path $file.Path -ErrorAction Stop;$Owner.Observations.Add($vhd)
  Assert-Import (-not $vhd.Attached -and [string]::IsNullOrEmpty($vhd.ParentPath) -and
   $vhd.VhdFormat.ToString() -ceq $disk.format -and @('Fixed','Dynamic') -ccontains $vhd.VhdType.ToString() -and
   $vhd.Size -ge 512 -and $vhd.Size -le 1099511627776 -and $vhd.Size % 512 -eq 0 -and
   ($null -eq $disk.vhdType -or $vhd.VhdType.ToString() -ceq $disk.vhdType) -and ($null -eq $disk.diskBytes -or $vhd.Size -eq $disk.diskBytes) -and
   $vhd.FileSize -eq $file.Bytes -and $file.Bytes -eq $disk.bytes -and $file.Sha256 -ceq $disk.sha256)
  # These are the actual direct backend/execution input disks. No nested
  # export tree, surrogate source VM, or host-mounted Linux filesystem exists.
  $entries.Add([pscustomobject]@{ordinal=$ordinal;relativeName=$file.Relative;kind='disk';participant=$disk.participant;
   sourceIdentitySha256=$disk.sourceIdentitySha256;bytes=$file.Bytes;sha256=$file.Sha256;nativeFileIdentity=$file.Native;
   diskObservation=[ordered]@{ordinal=$ordinal;format=$vhd.VhdFormat.ToString();vhdType=$vhd.VhdType.ToString();diskBytes=[long]$vhd.Size;diskIdentifier=([Guid]$vhd.DiskIdentifier).ToString('D').ToLowerInvariant()}})
  Assert-ColdFileBytes $Owner $file
 }
 Assert-Import ($entries.Count -eq $Owner.ColdFiles.Count)
 $Owner.ColdSourceInventory=[ordered]@{files=$entries.ToArray()};$Owner.ColdPhase='source-inspected'
 Write-ColdReply $Owner 'inspect-source-disks' @{}
}











function Get-ColdPlannedGeometry($Owner){
 Assert-Import ($Owner.ColdSelectedWorking.Count -eq 0 -and $null -eq $Owner.ColdVm -and
  $null -ne $Owner.ColdSourceInventory -and $Owner.ColdPhase -ceq 'source-inspected')
 $files=@($Owner.ColdSourceInventory.files);$specs=@($Owner.ColdPolicy.workingDisks)
 Assert-Import ($files.Count -ge 2 -and $files.Count -le 16 -and $specs.Count -ge $files.Count+1 -and $specs.Count -le $files.Count+2)
 $observed=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
 $engine=0;$engineFiles=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
 for($index=0;$index -lt $specs.Count;$index++){
  $spec=$specs[$index];Assert-ColdFields $spec @('relativeName','role','attachmentOrdinal','rootOrdinals')
  Assert-ColdRelativeName $spec.relativeName;Assert-ColdInteger $spec.attachmentOrdinal ($index+1) ($index+1)
  Assert-Import (@('observation-working','engine-working') -ccontains $spec.role -and
   @($files|Where-Object{$_.relativeName -ceq $spec.relativeName}).Count -eq 1)
  if($spec.role -ceq 'observation-working'){Assert-Import ($observed.Add($spec.relativeName))}else{
   Assert-Import ($engineFiles.Add($spec.relativeName) -and @($files|Where-Object{$_.relativeName -ceq $spec.relativeName -and $_.participant -ceq 'azure-backend'}).Count -eq 1);$engine++
  }
  Assert-Import (@($spec.rootOrdinals).Count -ge 1 -and @($spec.rootOrdinals).Count -le 16)
  $prior=-1;foreach($ordinal in @($spec.rootOrdinals)){Assert-ColdInteger $ordinal 0 15;Assert-Import ($ordinal -gt $prior);$prior=$ordinal}
 }
 Assert-Import ($observed.Count -eq $files.Count -and $engine -ge 1 -and $engine -le 2 -and $engine -eq @($files|Where-Object{$_.participant -ceq 'azure-backend'}).Count)
 $Owner.ColdGeometry=[ordered]@{version=2;stagedInputFiles=$files.Count;observationDisks=$observed.Count;engineDisks=$engine}
 return $Owner.ColdGeometry
}

function Copy-ColdSelectedWorkingDisks($Owner){
 Assert-ColdParent $Owner;Assert-ColdModules $Owner
 Assert-Import ($Owner.ColdSelectedWorking.Count -eq 0 -and $null -eq $Owner.ColdVm)
 $source=$Owner.ColdHeader.purpose -ceq 'source-Q'
 Assert-Import ($null -ne $Owner.ColdSourceInventory);$files=@($Owner.ColdSourceInventory.files)
 $specs=@($Owner.ColdPolicy.workingDisks);[void](Get-ColdPlannedGeometry $Owner)
 $roots=[Collections.Generic.Dictionary[int,string]]::new();$roleRoots=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
 [void](New-ColdDirectory $Owner 'working')
 for($index=0;$index -lt $specs.Count;$index++){
  $spec=$specs[$index];Assert-ColdFields $spec @('relativeName','role','attachmentOrdinal','rootOrdinals')
  Assert-ColdRelativeName $spec.relativeName;Assert-ColdInteger $spec.attachmentOrdinal ($index+1) ($index+1)
  Assert-Import (@('observation-working','engine-working','recipient-effective') -ccontains $spec.role -and
   (($source -and $spec.role -cne 'recipient-effective') -or (-not $source -and $spec.role -cne 'engine-working')))
  $ordinals=@($spec.rootOrdinals);Assert-Import ($ordinals.Count -ge 1 -and $ordinals.Count -le 16)
  $prior=-1;foreach($ordinal in $ordinals){Assert-ColdInteger $ordinal 0 15;Assert-Import ($ordinal -gt $prior);$prior=$ordinal
   Assert-Import ($roleRoots.Add($spec.role+':'+$ordinal.ToString([Globalization.CultureInfo]::InvariantCulture)))
   if($roots.ContainsKey([int]$ordinal)){Assert-Import ($roots[[int]$ordinal] -ceq $spec.relativeName)}else{$roots.Add([int]$ordinal,$spec.relativeName)}
  }
  $matches=@($files|Where-Object{$_.relativeName -ceq $spec.relativeName -and $_.kind -ceq 'disk'})
  Assert-Import ($matches.Count -eq 1);$entry=$matches[0]
  $rows=@($Owner.ColdFiles|Where-Object{$_.Ordinal -eq $entry.ordinal -and $_.Relative -ceq $entry.relativeName});Assert-Import ($rows.Count -eq 1);$original=$rows[0]
  Assert-ColdFileBytes $Owner $original
  $suffix='.vhdx';if($entry.relativeName.EndsWith('.vhd',[StringComparison]::OrdinalIgnoreCase)){$suffix='.vhd'}
  $relative='working/'+$spec.role+'-'+$spec.attachmentOrdinal.ToString('D3',[Globalization.CultureInfo]::InvariantCulture)+$suffix
  $leg=Copy-ColdOriginalFile $Owner $original $relative $spec.role
  Reset-ColdWorkingVhd $Owner $leg
  $Owner.ColdSelectedWorking.Add([pscustomobject]@{Spec=$spec;Leg=$leg;ManifestEntry=$entry})
 }
}

function Attach-ColdSelectedWorkingDisks($Owner){
 Assert-ColdParent $Owner;Assert-ColdModules $Owner
 Assert-Import ($Owner.ColdVm -is [Microsoft.HyperV.PowerShell.VirtualMachine] -and $Owner.ColdVm.State.ToString() -ceq 'Off' -and
  $Owner.ColdAttachmentCalls.Count -eq 0 -and $Owner.ColdSelectedWorking.Count -ge 1)
 foreach($selected in $Owner.ColdSelectedWorking){
  $leg=$selected.Leg;Assert-Import ($leg.ResetReturned);Assert-ColdFileBytes $Owner $leg.Copy
  $held=[pscustomobject]@{Selected=$selected;Entered=$true;Returned=$false;Actual=$null}
  $Owner.ColdAttachmentCalls.Add($held)
  $held.Actual=Add-VMHardDiskDrive -VM $Owner.ColdVm -ControllerType SCSI -ControllerNumber 0 -ControllerLocation $selected.Spec.attachmentOrdinal -Path $leg.Copy.Path -Passthru -ErrorAction Stop
  $held.Returned=$true
  Assert-Import ($null -ne $held.Actual -and $held.Actual.VMId -eq $Owner.ColdVm.Id -and
   $held.Actual.ControllerType.ToString() -ceq 'SCSI' -and $held.Actual.ControllerNumber -eq 0 -and
   $held.Actual.ControllerLocation -eq $selected.Spec.attachmentOrdinal -and
   $held.Actual.Path.Equals($leg.Copy.Path,[StringComparison]::OrdinalIgnoreCase))
 }
 $drives=@(Get-VMHardDiskDrive -VM $Owner.ColdVm -ErrorAction Stop)
 Assert-Import ($drives.Count -eq 1+$Owner.ColdSelectedWorking.Count)
 foreach($held in $Owner.ColdAttachmentCalls){$drive=$held.Actual
  Assert-Import (@($drives|Where-Object{$_.ControllerType.ToString() -ceq 'SCSI' -and $_.ControllerNumber -eq 0 -and
   $_.ControllerLocation -eq $drive.ControllerLocation -and $_.Path.Equals($drive.Path,[StringComparison]::OrdinalIgnoreCase)}).Count -eq 1)
  Assert-ColdFileBytes $Owner $held.Selected.Leg.Copy
 }
 [void](Observe-ColdOriginalVm $Owner 'Off')
}

function Get-ColdCopyTuple($Row){
 Assert-ColdNativeTuple $Row.Native;Assert-ColdDigest $Row.Sha256;Assert-ColdInteger $Row.Bytes 1 1099511627776
 return [ordered]@{volume=$Row.Native.volume;fileId=$Row.Native.fileId;created=$Row.Native.created;sha256=$Row.Sha256;bytes=$Row.Bytes}
}

function Get-ColdCopyLegDescriptor($Owner,$Leg){
 Assert-Import (@($Owner.ColdWorking|Where-Object{[object]::ReferenceEquals($_,$Leg)}).Count -eq 1)
 Assert-Import (@('observation-working','engine-working','clean-os') -ccontains $Leg.Role)
 Assert-ColdFileBytes $Owner $Leg.Source
 Assert-ColdFileBytes $Owner $Leg.Copy
 $source=Get-ColdCopyTuple $Leg.Source;$copy=Get-ColdCopyTuple $Leg.Copy
 Assert-Import ($source.volume -cne $copy.volume -or $source.fileId -cne $copy.fileId)
 Assert-Import ($Leg.AuthenticatedSha256 -ceq $source.sha256 -and $Leg.AuthenticatedBytes -eq $source.bytes)
 $disk=$null;$nativeImport=$null
 if($null -ne $Leg.BeforeVhd){
  $before=([Guid]$Leg.BeforeVhd.DiskIdentifier).ToString('D').ToLowerInvariant()
  $after=([Guid]$Leg.AfterVhd.DiskIdentifier).ToString('D').ToLowerInvariant()
  Assert-ColdUuid $before;Assert-ColdUuid $after;$reset=$null
  if($null -ne $Leg.ResetEvidence){
   Assert-Import ($Leg.ResetEntered -and $Leg.ResetReturned -and $Leg.ResetReadCloseEntered -and $Leg.ResetReadCloseReturned -and $before -cne $after)
   $reset=Get-ImportSha (ConvertTo-ColdBytes $Leg.ResetEvidence)
  }
  $disk=[ordered]@{sourceIdentifier=$before;copyIdentifier=$after;vpdResetEvidenceSha256=$reset}
 }
 $evidence=[ordered]@{version=1;operationId=$Owner.ColdHeader.operationId;role=$Leg.Role;source=$source;copy=$copy;
  originalReset=$Leg.ResetEvidence;originalImport=$nativeImport}
 return [ordered]@{ordinal=$Leg.Copy.Ordinal;role=$Leg.Role;source=$source;copy=$copy;
  authenticatedSha256=$Leg.AuthenticatedSha256;authenticatedBytes=$Leg.AuthenticatedBytes;
  nativeCopyEvidenceSha256=(Get-ImportSha (ConvertTo-ColdBytes $evidence));disk=$disk}
}

function New-ColdActualBirthObservation($Owner){
 Assert-ColdParent $Owner;Assert-ColdModules $Owner
 Assert-Import ($null -eq $Owner.ColdNative -and $null -ne $Owner.ColdGeometry -and
  $Owner.ColdVm -is [Microsoft.HyperV.PowerShell.VirtualMachine] -and $Owner.ColdVm.State.ToString() -ceq 'Off')
 [void](Observe-ColdOriginalVm $Owner 'Off')
 $g=$Owner.ColdGeometry;$q=$Owner.ColdHeader.purpose -ceq 'source-Q'
 $expectedFiles=$g.stagedInputFiles+$g.observationDisks+$g.engineDisks+1
 $expectedLegs=$g.observationDisks+$g.engineDisks+1
 $rows=@($Owner.ColdFiles|Where-Object{$null -ne $_.Relative})
 Assert-Import ($rows.Count -eq $expectedFiles -and $Owner.ColdWorking.Count -eq $expectedLegs)
 $files=[Collections.Generic.List[object]]::new();$ids=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
 foreach($row in $rows){
  Assert-ColdFileBytes $Owner $row
  Assert-Import ($ids.Add($row.Native.volume+':'+$row.Native.fileId));$files.Add((Get-ColdFileDescriptor $Owner $row))
 }
 $legs=@($Owner.ColdWorking|ForEach-Object{Get-ColdCopyLegDescriptor $Owner $_})
 $drives=@(Get-VMHardDiskDrive -VM $Owner.ColdVm -ErrorAction Stop|Sort-Object ControllerLocation)
 Assert-Import ($drives.Count -eq 1+$g.observationDisks+$g.engineDisks)
 $associations=[Collections.Generic.List[object]]::new()
 for($index=0;$index -lt $drives.Count;$index++){
  $drive=$drives[$index]
  Assert-Import ($drive.ControllerType.ToString() -ceq 'SCSI' -and $drive.ControllerNumber -eq 0 -and $drive.ControllerLocation -eq $index)
  $copy=@($Owner.ColdWorking|Where-Object{@('clean-os','observation-working','engine-working','recipient-effective') -ccontains $_.Role -and
   $_.Copy.Path.Equals($drive.Path,[StringComparison]::OrdinalIgnoreCase)})
  Assert-Import ($copy.Count -eq 1);$copy=$copy[0]
  Assert-ColdFileBytes $Owner $copy.Copy
  $disk=Get-VHD -Path $copy.Copy.Path -ErrorAction Stop;$Owner.Observations.Add($disk)
  Assert-Import (([Guid]$disk.DiskIdentifier).ToString('D').ToLowerInvariant() -ceq $copy.ResetEvidence.copyIdentifier)
  $source=$null
  if($copy.Role -cne 'clean-os'){
   $matches=@($Owner.ColdSourceInventory.files|Where-Object{$_.ordinal -eq $copy.Source.Ordinal -and $_.relativeName -ceq $copy.Source.Relative})
   Assert-Import ($matches.Count -eq 1);$entry=$matches[0]
   $source=[ordered]@{ordinal=$entry.ordinal;participant=$entry.participant;sourceIdentitySha256=$entry.sourceIdentitySha256;sha256=$entry.sha256}
  }
  $associations.Add([ordered]@{ordinal=$index;fileId=$copy.Copy.Native.fileId;diskIdentifier=$copy.ResetEvidence.copyIdentifier;
   controllerNumber=0;controllerLocation=$index;source=$source})
 }
 Assert-Import (@(Get-VMNetworkAdapter -VM $Owner.ColdVm -ErrorAction Stop).Count -eq 0 -and $Owner.ColdImported.Count -eq 0)
 $body=[ordered]@{version=1;purpose=$Owner.ColdHeader.purpose;hostUuid=$Owner.ColdHeader.hostUuid;parent=$Owner.ColdHeader.parent;
  operationId=$Owner.ColdHeader.operationId;claimSha256=$Owner.ColdHeader.claim.sha256;nativePolicySha256=$Owner.ColdHeader.coldNativePolicySha256;
  vmId=$Owner.ColdVm.Id.ToString('D').ToLowerInvariant();configurationId=$Owner.ColdConfiguration.ConfigurationID;
  pipeName=('\\.\pipe\gaia-cold-'+$Owner.ColdHeader.operationId+'-Q');files=$files.ToArray();
  importedVmIds=@($Owner.ColdImported|ForEach-Object{$_.Vm.Id.ToString('D').ToLowerInvariant()});copyLegs=$legs;
  diskAssociations=$associations.ToArray();network=$null;geometry=$g;sourceNamespaceMappings=$Owner.ColdPolicy.sourceNamespaceMappings;
  sourceDisks=$Owner.ColdHeader.sourceDisks;sourceDiskObservations=@($Owner.ColdSourceInventory.files|ForEach-Object{$_.diskObservation});physicalManifestSha256=$Owner.ColdHeader.physicalManifestSha256;
  sourceIdentitySha256=$Owner.ColdHeader.sourceIdentitySha256;source=$Owner.ColdHeader.source}
 $binding=Get-ImportSha (ConvertTo-ColdBytes $body);$body['nativeBindingSha256']=$binding
 $Owner.ColdNative=[pscustomobject]$body
 return $Owner.ColdNative
}

function Get-ColdModuleAcl($Owner,[string]$Path){
 Assert-HyperVRecoveryLocalPath $Path
 $security=Get-Acl -LiteralPath $Path -ErrorAction Stop
 $installer=[Security.Principal.NTAccount]::new('NT SERVICE','TrustedInstaller').Translate([Security.Principal.SecurityIdentifier]).Value
 $allowed=@('S-1-5-18','S-1-5-32-544',$Owner.PrincipalSid,$installer)
 Assert-Import ($allowed -ccontains $security.GetOwner([Security.Principal.SecurityIdentifier]).Value)
 $write=[Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor
  [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor
  [Security.AccessControl.FileSystemRights]::TakeOwnership
 foreach($rule in $security.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  if($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and ($rule.FileSystemRights -band $write) -ne 0){
   Assert-Import ($allowed -ccontains $rule.IdentityReference.Value)}
 }
 # This is an enrolled PUBLIC Windows module, not a private role directory.
 # Its normal OS servicing principal/hardlinks are not silently reclassified
 # as a three-SID private file. Exact actual SDDL+link count are separately pinned.
 return $security.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::All)
}

function Initialize-ColdModules($Owner){
 $fixed=@(@('Hyper-V','C:\Windows\System32\WindowsPowerShell\v1.0\Modules\Hyper-V\2.0.0.0\Hyper-V.psd1'),
  @('Storage','C:\Windows\System32\WindowsPowerShell\v1.0\Modules\Storage\Storage.psd1'),
  @('CimCmdlets','C:\Windows\System32\WindowsPowerShell\v1.0\Modules\CimCmdlets\CimCmdlets.psd1'))
 Assert-Import ($Owner.Modules.Count -eq 0 -and @($Owner.ColdPolicy.modules).Count -eq $fixed.Count)
 foreach($spec in $fixed){
  $expected=@($Owner.ColdPolicy.modules|Where-Object{$_.name -ceq $spec[0]});Assert-Import ($expected.Count -eq 1)
  $expected=$expected[0];Assert-Import ($expected.path.Equals($spec[1],[StringComparison]::OrdinalIgnoreCase) -and
   $expected.sha256 -cmatch '^[0-9a-f]{64}$' -and $expected.aclSha256 -cmatch '^[0-9a-f]{64}$')
  Assert-ColdInteger $expected.links 1 64
  $row=[pscustomobject]@{Path=$spec[1];Expected=$expected;File=$null;Native=[GaiaOriginalImportFile]::new();Original=$null;Actual=$null}
  $Owner.Modules.Add($row)
  $acl=Get-ColdModuleAcl $Owner $row.Path;Assert-Import ((Get-ImportSha ([Text.Encoding]::UTF8.GetBytes($acl))) -ceq $expected.aclSha256)
  $row.Native.Open($row.Path,$false);$info=$row.Native.ReadInfo()
  Assert-Import (($info.Attributes -band 0x410) -eq 0 -and $info.Links -eq $expected.links)
  $row.Original=[ordered]@{volume=$info.Volume.ToString('x8');fileId=$info.FileHigh.ToString('x8')+$info.FileLow.ToString('x8');
   created=$info.CreationHigh.ToString('x8')+$info.CreationLow.ToString('x8')}
  $row.File=[IO.FileStream]::new($row.Path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  Assert-Import ($row.File.Length -gt 0 -and $row.File.Length -le 262144)
  $bytes=Read-ImportExactly $row.File ([int]$row.File.Length);Assert-Import ($row.File.ReadByte() -eq -1 -and (Get-ImportSha $bytes) -ceq $expected.sha256)
  Import-Module -Name $row.Path -Force -ErrorAction Stop | Out-Null
  $actual=@(Get-Module -Name $spec[0] -ErrorAction Stop);Assert-Import ($actual.Count -eq 1);$row.Actual=$actual[0]
  Assert-Import ($row.Actual.Guid.ToString('D').ToLowerInvariant() -ceq $expected.guid -and $row.Actual.Version.ToString() -ceq $expected.version)
 }
 Assert-ColdModules $Owner
}

function Assert-ColdModules($Owner){
 Assert-Import ($Owner.Modules.Count -eq 3)
 foreach($row in $Owner.Modules){
  $info=$row.Native.ReadInfo();Assert-Import (($info.Attributes -band 0x410) -eq 0 -and $info.Links -eq $row.Expected.links -and
   $info.Volume.ToString('x8') -ceq $row.Original.volume -and ($info.FileHigh.ToString('x8')+$info.FileLow.ToString('x8')) -ceq $row.Original.fileId -and
   ($info.CreationHigh.ToString('x8')+$info.CreationLow.ToString('x8')) -ceq $row.Original.created -and
   $row.Native.CurrentPath().Substring(4).Equals($row.Path,[StringComparison]::OrdinalIgnoreCase))
  $acl=Get-ColdModuleAcl $Owner $row.Path;Assert-Import ((Get-ImportSha ([Text.Encoding]::UTF8.GetBytes($acl))) -ceq $row.Expected.aclSha256)
  $row.File.Position=0;$bytes=Read-ImportExactly $row.File ([int]$row.File.Length)
  Assert-Import ($row.File.ReadByte() -eq -1 -and (Get-ImportSha $bytes) -ceq $row.Expected.sha256)
  $actual=@(Get-Module -Name $row.Expected.name);Assert-Import ($actual.Count -eq 1 -and [object]::ReferenceEquals($actual[0],$row.Actual))
 }
}

function Assert-ColdFields($Value,[string[]]$Names){
 if($Value -is [Collections.Specialized.OrderedDictionary] -or $Value -is [hashtable]){
  $actual=@($Value.Keys);foreach($key in $actual){Assert-Import ($key -is [string])}
 }else{Assert-Import ($Value -is [pscustomobject]);$actual=@($Value.PSObject.Properties.Name)}
 Assert-Import ($actual.Count -eq $Names.Count);foreach($name in $Names){Assert-Import ($actual -ccontains $name)}
}

function Assert-ColdRelativeName($Value){
 Assert-Import ($Value -is [string])
 Assert-ImportRelativeName $Value
 Assert-Import ([Text.UTF8Encoding]::new($false,$true).GetByteCount($Value) -le 1024 -and $Value.Split('/').Count -le 32)
}

function Assert-ColdDigest($Value){Assert-Import ($Value -is [string] -and $Value -cmatch '^[0-9a-f]{64}$')}

function Assert-ColdUuid($Value){
 Assert-Import ($Value -is [string] -and $Value -cmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
 Assert-Import (([Guid]$Value).ToString('D').ToLowerInvariant() -ceq $Value)
}



function Assert-ColdRuntime($Runtime,[string]$Purpose){
 $keys=@('image','memoryBytes','cpuCount','generation','toolProfileSha256','schemaProfileSha256','layoutProfileSha256','guestBootstrap')

 Assert-ColdFields $Runtime $keys
 Assert-ColdInteger $Runtime.memoryBytes 4294967296 1099511627776;Assert-ColdInteger $Runtime.cpuCount 2 64
 Assert-ColdInteger $Runtime.generation 2 2;Assert-Import ($Runtime.memoryBytes%1048576 -eq 0)
 foreach($field in @('toolProfileSha256','schemaProfileSha256','layoutProfileSha256')){Assert-ColdDigest $Runtime.$field}
 Assert-ColdFields $Runtime.image @('path','volume','fileId','created','hostUuid','bytes','sha256','aclSha256')
 Assert-Import ($Runtime.image.path -is [string] -and $Runtime.image.path -cmatch '^[A-Za-z]:\\' -and
  $Runtime.image.volume -cmatch '^[0-9a-f]{8}$' -and $Runtime.image.fileId -cmatch '^[0-9a-f]{16}$' -and
  $Runtime.image.created -cmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$')
 Assert-ColdUuid $Runtime.image.hostUuid;Assert-ColdInteger $Runtime.image.bytes 1 1099511627776
 Assert-ColdDigest $Runtime.image.sha256;Assert-ColdDigest $Runtime.image.aclSha256
 $guest=$Runtime.guestBootstrap;Assert-ColdFields $guest @('version','os','architecture','python','node','bootstrap')
 Assert-ColdInteger $guest.version 2 2;Assert-Import ($guest.os -ceq 'ubuntu-24.04' -and $guest.architecture -ceq 'x64')
 foreach($field in @('python','node')){Assert-ColdFields $guest.$field @('version','path','binarySha256');Assert-ColdDigest $guest.$field.binarySha256}
 Assert-Import ($guest.python.version -ceq '3.12.10' -and $guest.python.path -ceq '/opt/gaia-recovery/python/bin/python3' -and
  $guest.node.version -ceq '24.22.1' -and $guest.node.path -ceq '/opt/gaia/node/bin/node')
 Assert-ColdFields $guest.bootstrap @('path','sourceSha256','unitPath','unitSha256')
 Assert-ColdDigest $guest.bootstrap.sourceSha256;Assert-ColdDigest $guest.bootstrap.unitSha256
 Assert-Import ($guest.bootstrap.path -ceq '/opt/gaia-recovery/bootstrap/cold_recovery_guest_bootstrap.py' -and
  $guest.bootstrap.unitPath -ceq '/etc/systemd/system/gaia-cold-recovery-bootstrap.service')

}

function Read-ColdHeader($Owner){
 Assert-Import (-not $Owner.EntryEntered -and $null -eq $Owner.ColdHeader);$Owner.EntryEntered=$true
 $Owner.Input=[Console]::OpenStandardInput();$Owner.Output=[Console]::OpenStandardOutput()
 Assert-Import ([Text.Encoding]::ASCII.GetString((Read-ColdExactly $Owner.Input 8)) -ceq 'GACQDS01')
 $packet=Read-ColdPacket $Owner;Assert-Import ($packet.Tag -eq 1)
 $h=Read-ColdJson $packet.Body @('version','profile','purpose','operationId','enrollmentSha256','captureInstructionSha256','claim','parent','hostUuid','principalSid',
  'importerSha256','protectScriptSha256','coldNativePolicySha256','runtime','sourceImagesSha256','sourceCutSha256','physicalManifestSha256','sourceIdentitySha256','source','sourceDisks','files')
 Assert-ColdInteger $h.version 1 1
 Assert-Import ($h.profile -ceq 'gaia-current-composite-source-q-v1' -and $h.purpose -ceq 'source-Q')
 foreach($field in @('operationId','hostUuid')){Assert-ColdUuid $h.$field}
 foreach($field in @('enrollmentSha256','captureInstructionSha256','importerSha256','protectScriptSha256','coldNativePolicySha256','sourceImagesSha256','sourceCutSha256','physicalManifestSha256','sourceIdentitySha256')){Assert-ColdDigest $h.$field}
 Assert-Import ($h.principalSid -is [string] -and $h.principalSid -cmatch '^S-1-5-21-(?:[0-9]+-){3}[0-9]+$')
 Assert-ColdFields $h.claim @('path','sha256','bytes');Assert-ColdDigest $h.claim.sha256;Assert-ColdInteger $h.claim.bytes 1 8388608
 Assert-Import ($h.claim.path -is [string] -and $h.claim.path.StartsWith('/') -and $h.claim.path.Length -le 4096)
 Assert-ColdFields $h.parent @('path','volume','fileId','created','hostUuid')
 Assert-ColdUuid $h.parent.hostUuid;Assert-Import ($h.parent.hostUuid -ceq $h.hostUuid -and
  $h.parent.path -is [string] -and $h.parent.path -cmatch '^[A-Za-z]:\\' -and $h.parent.path.Length -le 1024 -and
  $h.parent.volume -cmatch '^[0-9a-f]{8}$' -and $h.parent.fileId -cmatch '^[0-9a-f]{16}$' -and
  $h.parent.created -cmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$')
 Assert-ColdFields $h.source @('assignment','bootId','publicKeySha256','credentialEpoch','policy','identityStateSha256','assignmentStateSha256','configurationSha256','software','native','data')
 Assert-ColdUuid $h.source.bootId
 Assert-Import ((Get-ImportSha (ConvertTo-ColdBytes $h.source)) -ceq $h.sourceIdentitySha256)
 Assert-ColdRuntime $h.runtime $h.purpose;Assert-Import ($h.runtime.image.hostUuid -ceq $h.hostUuid)
 $specs=@($h.files);$disks=@($h.sourceDisks)
 Assert-Import ($specs.Count -ge 2 -and $specs.Count -le 16 -and $disks.Count -eq $specs.Count)
 [long]$total=0;$participants=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
 $identities=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
 for($i=0;$i -lt $specs.Count;$i++){
  $file=$specs[$i];$disk=$disks[$i]
  Assert-ColdFields $file @('ordinal','bytes','sha256');Assert-ColdInteger $file.ordinal $i $i
  Assert-ColdFields $disk @('ordinal','participant','sourceIdentitySha256','format','vhdType','diskBytes','bytes','sha256')
  Assert-ColdInteger $disk.ordinal $i $i
  Assert-Import (@('azure-backend','execution') -ccontains $disk.participant)
  [void]$participants.Add($disk.participant);Assert-ColdDigest $disk.sourceIdentitySha256
  Assert-Import ($identities.Add($disk.sourceIdentitySha256))
  Assert-ColdInteger $file.bytes 1 1099511627776;Assert-ColdDigest $file.sha256
  Assert-Import ($disk.bytes -eq $file.bytes -and $disk.sha256 -ceq $file.sha256)
  if($disk.participant -ceq 'azure-backend'){
   Assert-ColdInteger $disk.diskBytes 512 1099511627776
   Assert-Import ($disk.diskBytes % 512 -eq 0 -and $disk.format -ceq 'VHD' -and $disk.vhdType -ceq 'Fixed' -and $disk.bytes -eq $disk.diskBytes+512)
  }else{
   Assert-Import (@('VHD','VHDX') -ccontains $disk.format -and $null -eq $disk.vhdType -and $null -eq $disk.diskBytes)
  }
  $total+=[long]$file.bytes;Assert-Import ($total -le 1099511627776)
 }
 Assert-Import ($participants.Count -eq 2 -and (Get-ImportSha (ConvertTo-ColdBytes $disks)) -ceq $h.sourceImagesSha256)
 $Owner.ColdHeader=$h;$Owner.HeaderSha=Get-ImportSha $packet.Body
}

function Assert-ColdNativeTuple($Tuple){
 Assert-ColdFields $Tuple @('volume','fileId','created')
 Assert-Import ($Tuple.volume -is [string] -and $Tuple.volume -cmatch '^[a-f0-9]{8}$' -and
  $Tuple.fileId -is [string] -and $Tuple.fileId -cmatch '^[a-f0-9]{16}$' -and
  $Tuple.created -is [string] -and $Tuple.created -cmatch '^[a-f0-9]{16}$')
}

function Assert-ColdSourceNamespacePolicy($Mappings){
 $rows=@($Mappings);Assert-Import ($rows.Count -ge 1 -and $rows.Count -le 128 -and (ConvertTo-ColdBytes $rows).Length -le 262144)
 $namespace=$null;$previous=$null;$filesystems=@{}
 foreach($row in $rows){
  Assert-ColdFields $row @('originalNamespace','originalPrefix','rootOrdinal','relativePrefix','filesystemUuid')
  Assert-Import ($row.originalNamespace -is [string] -and $row.originalNamespace -cmatch '^mnt:\[[1-9][0-9]{0,29}\]$')
  if($null -eq $namespace){$namespace=$row.originalNamespace}else{Assert-Import ($namespace -ceq $row.originalNamespace)}
  Assert-ColdInteger $row.rootOrdinal 0 15;Assert-ColdUuid $row.filesystemUuid
  foreach($kind in @('originalPrefix','relativePrefix')){
   $path=$row.$kind;Assert-Import ($path -is [string] -and [Text.Encoding]::UTF8.GetByteCount($path) -le 4096 -and
    $path -notmatch '[\x00-\x1f\x7f\\]')
   if($kind -ceq 'originalPrefix'){Assert-Import ($path.StartsWith('/'));if($path -ceq '/') {continue};$path=$path.Substring(1)}
   else{Assert-Import (-not $path.StartsWith('/'));if($path -ceq ''){continue}}
   foreach($part in $path.Split('/')){Assert-Import ($part.Length -gt 0 -and $part -cne '.' -and $part -cne '..')}
  }
  $prefix=[Text.Encoding]::UTF8.GetBytes($row.originalPrefix)
  if($null -ne $previous){
   $comparison=0;$length=[Math]::Min($previous.Length,$prefix.Length)
   for($i=0;$i -lt $length;$i++){if($previous[$i] -ne $prefix[$i]){$comparison=[int]$previous[$i]-[int]$prefix[$i];break}}
   if($comparison -eq 0){$comparison=$previous.Length-$prefix.Length};Assert-Import ($comparison -lt 0)
  };$previous=$prefix
  $key=$row.rootOrdinal.ToString([Globalization.CultureInfo]::InvariantCulture)
  if($filesystems.ContainsKey($key)){Assert-Import ($filesystems[$key] -ceq $row.filesystemUuid)}else{$filesystems[$key]=$row.filesystemUuid}
 }
}

function Bind-ColdOriginalGuest($Owner){
 Assert-Import ($null -ne $Owner.ColdNative -and $Owner.ColdStartReturned -and $Owner.ColdPipeOpenReturned -and
  $Owner.ColdGuestControlCount -eq 0 -and $Owner.ColdGuestReplyCount -eq 0)
 Assert-Import ([Text.Encoding]::ASCII.GetString((Read-ColdGuestExactly $Owner 8)) -ceq 'GCBOOT02')
 $native=$Owner.ColdNative;$runtime=$Owner.ColdHeader.runtime
 $associations=[Collections.Generic.List[object]]::new();$engines=[Collections.Generic.List[object]]::new()
 foreach($association in @($native.diskAssociations)){
  $legs=@($native.copyLegs|Where-Object{$_.copy.fileId -ceq $association.fileId -and
   @('clean-os','observation-working','engine-working','recipient-effective') -ccontains $_.role})
  Assert-Import ($legs.Count -eq 1)
  $files=@($native.files|Where-Object{$_.fileId -ceq $association.fileId});Assert-Import ($files.Count -eq 1)
  $associations.Add([ordered]@{ordinal=$association.ordinal;fileId=$association.fileId;diskIdentifier=$association.diskIdentifier;
   controllerNumber=$association.controllerNumber;controllerLocation=$association.controllerLocation;leg=$legs[0].role;initialSha256=$files[0].sha256;source=$association.source})
 }
 foreach($selected in $Owner.ColdSelectedWorking){if($selected.Spec.role -ceq 'engine-working'){
  foreach($ordinal in @($selected.Spec.rootOrdinals)){$engines.Add([ordered]@{rootOrdinal=$ordinal;attachmentOrdinal=$selected.Spec.attachmentOrdinal})}
 }}
 Assert-Import ($engines.Count -le 2)
 Send-ColdGuestControl $Owner ([ordered]@{version=2;phase='bind-original';purpose=$Owner.ColdHeader.purpose;operationId=$Owner.ColdHeader.operationId;
  sourceCutSha256=$Owner.ColdHeader.sourceCutSha256;sourceImagesSha256=$Owner.ColdHeader.sourceImagesSha256;nativeBindingSha256=$native.nativeBindingSha256;
  guestBootstrap=$runtime.guestBootstrap;toolProfileSha256=$runtime.toolProfileSha256;schemaProfileSha256=$runtime.schemaProfileSha256;
  layoutProfileSha256=$runtime.layoutProfileSha256;diskAssociations=$associations.ToArray();engineAssociations=$engines.ToArray();sourceDisks=$Owner.ColdHeader.sourceDisks;sourceDiskObservations=$native.sourceDiskObservations;
  physicalManifestSha256=$Owner.ColdHeader.physicalManifestSha256;sourceIdentitySha256=$Owner.ColdHeader.sourceIdentitySha256;source=$Owner.ColdHeader.source})
 $bound=Read-ColdGuestControl $Owner @('phase','nativeBindingSha256')
 Assert-Import ($bound.phase -ceq 'bound-original' -and $bound.nativeBindingSha256 -ceq $native.nativeBindingSha256)
}

function Assert-ColdLiveOriginal($Owner){
 Assert-ColdParent $Owner;Assert-ColdModules $Owner
 Assert-Import ($null -ne $Owner.ColdNative -and $Owner.ColdStartReturned -and $Owner.ColdPipeOpenReturned)
 [void](Observe-ColdOriginalVm $Owner 'Running');$Owner.ColdPipe.AssertProtected($Owner.PrincipalSid)
 $drives=@(Get-VMHardDiskDrive -VM $Owner.ColdVm -ErrorAction Stop)
 Assert-Import ($drives.Count -eq @($Owner.ColdNative.diskAssociations).Count)
 foreach($association in @($Owner.ColdNative.diskAssociations)){
  $files=@($Owner.ColdFiles|Where-Object{$_.Native.fileId -ceq $association.fileId -and $null -ne $_.Relative})
  Assert-Import ($files.Count -eq 1);$file=$files[0]
  Assert-ImportNativeFile $file.Reader $file.Native $file.Path
  Assert-Import (@($drives|Where-Object{$_.ControllerType.ToString() -ceq 'SCSI' -and $_.ControllerNumber -eq $association.controllerNumber -and
   $_.ControllerLocation -eq $association.controllerLocation -and $_.Path.Equals($file.Path,[StringComparison]::OrdinalIgnoreCase)}).Count -eq 1)
 }
 # These descriptors record the actual BIRTH bytes/lineage, not a promise that
 # live clean OS/engine VHD files are immutable. Current engine/filesystem
 # content is measured only by the separately owned original guest collector.
 # Immutable extracted originals, staged inputs and Off imports remain exact.
 $active=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
 foreach($association in @($Owner.ColdNative.diskAssociations)){[void]$active.Add($association.fileId)}
 foreach($file in $Owner.ColdFiles){if(-not $active.Contains($file.Native.fileId)){Assert-ColdFileBytes $Owner $file}}
 foreach($imported in $Owner.ColdImported){Assert-ImportOffUnbound $imported.Vm}
 Assert-Import (@(Get-VMNetworkAdapter -VM $Owner.ColdVm -ErrorAction Stop).Count -eq 0)
}

function Read-ColdGuestExactly($Owner,[int]$Count){
 Assert-Import ($Count -ge 0 -and $Count -le 131072 -and $null -ne $Owner.ColdPipe)
 $result=[byte[]]::new($Count);$offset=0
 while($offset -lt $Count){
  Assert-Import ($Owner.Deadline.Elapsed.TotalHours -lt 2)
  if($Owner.ColdPipeBuffer.Length -eq 0){$Owner.ColdPipeBuffer=$Owner.ColdPipe.Read(65536)}
  $take=[Math]::Min($Count-$offset,$Owner.ColdPipeBuffer.Length)
  [Array]::Copy($Owner.ColdPipeBuffer,0,$result,$offset,$take);$offset+=$take
  $remaining=[byte[]]::new($Owner.ColdPipeBuffer.Length-$take)
  [Array]::Copy($Owner.ColdPipeBuffer,$take,$remaining,0,$remaining.Length);$Owner.ColdPipeBuffer=$remaining
 };return ,$result
}

function Get-ColdFixedGuestWorkflow([string]$Purpose){
 Assert-Import ($Purpose -ceq 'source-Q')
 $plan='{"Input":["bind-original","reserve-original-input","install-original-input","reserve-source-normal-inputs","install-source-normal-input","install-source-normal-input","install-source-normal-input","install-source-normal-input","prepare-source-normal-view","assert-source-normal-phase","assert-source-normal-phase","assert-source-normal-phase","assert-source-normal-phase","assert-source-normal-phase","assert-source-normal-phase","assert-source-normal-phase","assert-source-normal-phase","reserve-source-phase-execution","install-source-phase-execution","assert-source-normal-phase","assert-source-normal-phase","assert-source-normal-phase","source-normal-phase-END","execute-source-normal-view","collector-begin","consumer-END","close-observations"],"Output":["bound-original","source-runtime","original-input-delivered","source-normal-inputs","source-normal-input-delivered","source-normal-input-delivered","source-normal-input-delivered","source-normal-input-delivered","prepare-source-normal-view","assert-source-normal-phase","assert-source-normal-phase","assert-source-normal-phase","assert-source-normal-phase","assert-source-normal-phase","assert-source-normal-phase","assert-source-normal-phase","assert-source-normal-phase","reserve-source-phase-execution","source-phase-execution-delivered","assert-source-normal-phase","assert-source-normal-phase","assert-source-normal-phase","source-normal-phase-END","execute-source-normal-view","collector-begin","collection-complete","consumer-END","observations-closed"]}'
 return ($plan|ConvertFrom-Json)
}

function Assert-ColdGuestWorkflowRecord($Owner,[string]$Direction,[string]$Phase,[long]$Bytes,[int]$Index){
 Assert-Import (@('input','output') -ccontains $Direction)
 $plan=Get-ColdFixedGuestWorkflow $Owner.ColdHeader.purpose
 $rows=if($Direction -ceq 'input'){@($plan.Input)}else{@($plan.Output)}
 Assert-Import ($Index -ge 0 -and $Index -lt $rows.Count -and $rows[$Index] -ceq $Phase)
 $limit=if($Direction -ceq 'output'){8192}elseif($Phase -ceq 'bind-original'){131071}elseif(@('prepare-source-normal-view','collector-begin') -ccontains $Phase){32768}else{4096}
 Assert-Import ($Bytes -gt 0 -and $Bytes -le $limit)
}

function Send-ColdGuestControl($Owner,$Record){
 $raw=ConvertTo-ColdBytes $Record
 Assert-ColdGuestWorkflowRecord $Owner 'input' $Record.phase $raw.Length $Owner.ColdGuestControlCount
 Assert-Import ($raw.Length -gt 0 -and $raw.Length -lt 131072 -and $Owner.ColdGuestControlCount -lt 128 -and
  $Owner.ColdGuestControlBytes+$raw.Length -le 1048576)
 $Owner.ColdGuestControlCount++;$Owner.ColdGuestControlBytes+=$raw.Length
 $packet=[byte[]]::new($raw.Length+5);$prefix=Write-ColdU32 ([uint32]($raw.Length+1))
 [Array]::Copy($prefix,0,$packet,0,4);$packet[4]=1;[Array]::Copy($raw,0,$packet,5,$raw.Length)
 $Owner.ColdPipe.Write($packet)
}

function Read-ColdGuestControl($Owner,[string[]]$Keys){
 $length=Read-ColdU32 (Read-ColdGuestExactly $Owner 4)
 Assert-Import ($length -gt 1 -and $length -le 131072 -and $Owner.ColdGuestReplyCount -lt 128 -and
  $Owner.ColdGuestReplyBytes+$length-1 -le 1048576)
 $packet=Read-ColdGuestExactly $Owner ([int]$length);Assert-Import ($packet[0] -eq 1)
 $raw=[byte[]]::new($packet.Length-1);[Array]::Copy($packet,1,$raw,0,$raw.Length)
 $Owner.ColdGuestReplyCount++;$Owner.ColdGuestReplyBytes+=$raw.Length
 $record=Read-ColdJson $raw $Keys
 Assert-ColdGuestWorkflowRecord $Owner 'output' $record.phase $raw.Length ($Owner.ColdGuestReplyCount-1)
 return $record
}

function Assert-ColdSourceRuntimeReference($Reference){
 Assert-ColdFields $Reference @('profile','sha256','bytes')
 Assert-Import ($Reference.profile -ceq 'gaia-original-source-runtime-wrapper-v1')
 Assert-ColdDigest $Reference.sha256;Assert-ColdInteger $Reference.bytes 1 262144
}

function Reserve-ColdOriginalSourceRuntime($Owner,$Command){
 Assert-Import ($null -ne $Owner.ColdNative -and -not $Owner.ColdOriginalInputEntered -and
  -not $Owner.ColdCollectorActive -and -not $Owner.ColdGuestReservations.ContainsKey('source-runtime'))
 Assert-ColdFields $Command @('version','phase','sequence','operationId','claimSha256','sourceDeploymentInput')
 Assert-Import ($Command.version -eq 2 -and $Command.phase -ceq 'reserve-original-input' -and $Command.sequence -eq $Owner.Sequence -and
  $Command.operationId -ceq $Owner.ColdHeader.operationId -and $Command.claimSha256 -ceq $Owner.ColdHeader.claim.sha256)
 Assert-ColdSourceRuntimeReference $Command.sourceDeploymentInput
 # Reserve before the first guest request. A thrown/unreturned request is not
 # permission to manufacture another directory, transfer or native Job.
 $Owner.ColdOriginalInputEntered=$true;$reference=$Command.sourceDeploymentInput
 Send-ColdGuestControl $Owner ([ordered]@{phase='reserve-original-input';sourceDeploymentInput=$reference})
 $reservation=Read-ColdGuestControl $Owner @('phase','path','nativeBindingSha256','sourceDeploymentInput')
 $parent='/run/gaia-recovery/incoming/'+$Owner.ColdHeader.operationId+'/source-runtime'
 Assert-Import ($reservation.phase -ceq 'source-runtime' -and $reservation.path -ceq $parent -and
  $reservation.nativeBindingSha256 -ceq $Owner.ColdNative.nativeBindingSha256 -and
  [Convert]::ToBase64String((ConvertTo-ColdBytes $reservation.sourceDeploymentInput)) -ceq
   [Convert]::ToBase64String((ConvertTo-ColdBytes $reference)))
 $Owner.ColdGuestReservations.Add('source-runtime',$reservation)
 [void](New-ColdDirectory $Owner 'control-inputs')
 $path=$Owner.ColdHeader.parent.path+'\control-inputs\source-runtime.bin'
 $row=[pscustomobject]@{Ordinal=0;Path=$path;Relative='control-inputs/source-runtime.bin';Bytes=[long]$reference.bytes;
  Sha256=$reference.sha256;Writer=[GaiaOriginalImportFile]::new();Reader=$null;Native=$null;Authenticated=$false;
  ReadOpenEntered=$false;ReadOpenReturned=$false}
 # These private delivery bytes are not native disk birth geometry.
 $Owner.ColdPayloadFiles.Add($row);Assert-ColdSpace $Owner $row.Bytes
 $row.Writer.Open($row.Path,$true);$row.Native=Get-ImportNativeTuple $row.Writer
 Assert-Import ((Get-ColdFileLength $row.Writer) -eq 0)
 Write-ColdReply $Owner 'reserve-original-input' @{sourceDeploymentInput=$reference}
 [long]$offset=0;$hash=[Security.Cryptography.SHA256]::Create()
 try{
  while($offset -lt $row.Bytes){
   Assert-Import ($Owner.Deadline.Elapsed.TotalHours -lt 2)
   $packet=Read-ColdPacket $Owner
   Assert-Import ($packet.Tag -eq 2 -and $packet.Body.Length -ge 13 -and $packet.Body.Length -le 65548 -and
    (Read-ColdU32 $packet.Body) -eq 0)
   [uint64]$at=0;for($i=4;$i -lt 12;$i++){$at=$at*256+$packet.Body[$i]}
   $count=$packet.Body.Length-12;Assert-Import ($at -eq [uint64]$offset -and $offset+$count -le $row.Bytes)
   $bytes=[byte[]]::new($count);[Array]::Copy($packet.Body,12,$bytes,0,$count)
   $row.Writer.Write($bytes);[void]$hash.TransformBlock($bytes,0,$count,$null,0);$offset+=$count
  }
  [void]$hash.TransformFinalBlock([byte[]]::new(0),0,0)
  Assert-Import (([BitConverter]::ToString($hash.Hash)).Replace('-','').ToLowerInvariant() -ceq $row.Sha256)
 }finally{$hash.Dispose()}
 $end=Read-ColdPacket $Owner;Assert-Import ($end.Tag -eq 3)
 $declared=Read-ColdJson $end.Body @('ordinal','bytes','sha256')
 Assert-Import ($declared.ordinal -eq 0 -and $declared.bytes -ceq $row.Bytes.ToString([Globalization.CultureInfo]::InvariantCulture) -and
  $declared.sha256 -ceq $row.Sha256)
 Complete-ColdFile $Owner $row
 $copied=Copy-ColdOriginalPayloadFile $Owner 'source-runtime' $row 0
 Send-ColdGuestControl $Owner ([ordered]@{phase='install-original-input';sourceDeploymentInput=$reference;file=$copied})
 $accepted=Read-ColdGuestControl $Owner @('phase','sourceDeploymentInput','nativeBindingSha256','writerCloseReturned')
 Assert-Import ($accepted.phase -ceq 'original-input-delivered' -and $accepted.writerCloseReturned -is [bool] -and
  $accepted.writerCloseReturned -and $accepted.nativeBindingSha256 -ceq $Owner.ColdNative.nativeBindingSha256 -and
  [Convert]::ToBase64String((ConvertTo-ColdBytes $accepted.sourceDeploymentInput)) -ceq
   [Convert]::ToBase64String((ConvertTo-ColdBytes $reference)))
 Assert-ColdFileBytes $Owner $row;$Owner.ColdOriginalInputReturned=$true
 Write-ColdReply $Owner 'original-input-delivered' @{sourceDeploymentInput=$reference}
}

function Reserve-ColdOriginalSourceNormalInputs($Owner,$Command){
 Assert-ColdLiveOriginal $Owner
 Assert-Import ($Owner.ColdHeader.purpose -ceq 'source-Q' -and $Owner.ColdOriginalInputReturned -and
  -not $Owner.ColdSourceNormalEntered -and -not $Owner.ColdCollectorActive)
 Assert-ColdFields $Command.references @('permission','ancestors','execution','receiver')
 foreach($key in @('permission','ancestors','execution','receiver')){
  $reference=$Command.references.$key;Assert-ColdFields $reference @('bytes','sha256')
  Assert-ColdInteger $reference.bytes 1 $(if($key -ceq 'execution'){1048576}elseif($key -ceq 'receiver'){262144}else{65536});Assert-ColdDigest $reference.sha256
 }
 $Owner.ColdSourceNormalEntered=$true
 Send-ColdGuestControl $Owner ([ordered]@{phase='reserve-source-normal-inputs';references=$Command.references})
 $reserved=Read-ColdGuestControl $Owner @('phase','references','nativeBindingSha256','parents')
 Assert-Import ($reserved.phase -ceq 'source-normal-inputs' -and $reserved.nativeBindingSha256 -ceq $Owner.ColdNative.nativeBindingSha256 -and
  [Convert]::ToBase64String((ConvertTo-ColdBytes $reserved.references)) -ceq [Convert]::ToBase64String((ConvertTo-ColdBytes $Command.references)) -and
  @($reserved.parents).Count -eq 4)
 $phases=@('normal-permission','normal-ancestors','normal-execution','normal-receiver');$roles=@('permission','ancestors','execution','receiver')
 for($ordinal=0;$ordinal -lt 4;$ordinal++){
  $parent=$reserved.parents[$ordinal];Assert-ColdFields $parent @('ordinal','phase','path')
  $expected='/run/gaia-recovery/incoming/'+$Owner.ColdHeader.operationId+'/'+$phases[$ordinal]
  Assert-Import ($parent.ordinal -eq $ordinal -and $parent.phase -ceq $phases[$ordinal] -and $parent.path -ceq $expected -and
   -not $Owner.ColdGuestReservations.ContainsKey($phases[$ordinal]))
  $Owner.ColdGuestReservations.Add($phases[$ordinal],[pscustomobject]@{phase=$phases[$ordinal];path=$expected;nativeBindingSha256=$Owner.ColdNative.nativeBindingSha256})
 }
 $directory=New-ColdDirectory $Owner 'source-normal-inputs'
 Write-ColdReply $Owner 'reserve-source-normal-inputs' @{references=$Command.references}
 for($ordinal=0;$ordinal -lt 4;$ordinal++){
  $reference=$Command.references.($roles[$ordinal]);Assert-ColdSpace $Owner ([long]$reference.bytes)
  $path=$directory.Path+'\source-normal-'+$ordinal.ToString('D1',[Globalization.CultureInfo]::InvariantCulture)+'.bin'
  $row=[pscustomobject]@{Ordinal=$ordinal;Path=$path;Relative=('source-normal-inputs/source-normal-'+$ordinal+'.bin');Bytes=[long]$reference.bytes;
   Sha256=$reference.sha256;Writer=[GaiaOriginalImportFile]::new();Reader=$null;Native=$null;Authenticated=$false;ReadOpenEntered=$false;ReadOpenReturned=$false}
  $Owner.ColdPayloadFiles.Add($row);$row.Writer.Open($path,$true);$row.Native=Get-ImportNativeTuple $row.Writer
  [long]$offset=0;$hash=[Security.Cryptography.SHA256]::Create()
  try{
   while($offset -lt $row.Bytes){
    Assert-Import ($Owner.Deadline.Elapsed.TotalHours -lt 2)
    $packet=Read-ColdPacket $Owner
    Assert-Import ($packet.Tag -eq 2 -and $packet.Body.Length -ge 13 -and $packet.Body.Length -le 65548 -and
     (Read-ColdU32 $packet.Body) -eq $ordinal)
    [uint64]$at=0;for($i=4;$i -lt 12;$i++){$at=$at*256+$packet.Body[$i]}
    $count=$packet.Body.Length-12;Assert-Import ($at -eq [uint64]$offset -and $offset+$count -le $row.Bytes)
    $data=[byte[]]::new($count);[Array]::Copy($packet.Body,12,$data,0,$count)
    $row.Writer.Write($data);[void]$hash.TransformBlock($data,0,$count,$null,0);$offset+=$count
   }
   [void]$hash.TransformFinalBlock([byte[]]::new(0),0,0)
   Assert-Import (([BitConverter]::ToString($hash.Hash)).Replace('-','').ToLowerInvariant() -ceq $row.Sha256)
  }finally{$hash.Dispose()}
  $end=Read-ColdPacket $Owner;Assert-Import ($end.Tag -eq 3)
  $body=Read-ColdJson $end.Body @('ordinal','bytes','sha256')
  Assert-Import ($body.ordinal -eq $ordinal -and $body.bytes -ceq $row.Bytes.ToString([Globalization.CultureInfo]::InvariantCulture) -and
   $body.sha256 -ceq $row.Sha256)
  Complete-ColdFile $Owner $row
  $copied=Copy-ColdOriginalPayloadFile $Owner $phases[$ordinal] $row 0
  Send-ColdGuestControl $Owner ([ordered]@{phase='install-source-normal-input';ordinal=$ordinal;reference=$reference;file=$copied})
  $accepted=Read-ColdGuestControl $Owner @('phase','ordinal','reference','nativeBindingSha256','writerCloseReturned')
  Assert-Import ($accepted.phase -ceq 'source-normal-input-delivered' -and $accepted.ordinal -eq $ordinal -and
   $accepted.nativeBindingSha256 -ceq $Owner.ColdNative.nativeBindingSha256 -and $accepted.writerCloseReturned -is [bool] -and
   $accepted.writerCloseReturned -and [Convert]::ToBase64String((ConvertTo-ColdBytes $accepted.reference)) -ceq
    [Convert]::ToBase64String((ConvertTo-ColdBytes $reference)))
  Assert-ColdFileBytes $Owner $row
  Write-ColdReply $Owner 'source-normal-input-delivered' @{ordinal=$ordinal;reference=$reference}
 }
 $Owner.ColdSourceNormalReturned=$true
}

function Assert-ColdPolicy($Owner){
 $policy=$Owner.ColdPolicy;$h=$Owner.ColdHeader
 Assert-ColdFields $policy @('version','profile','purpose','hostUuid','principalSid','parent','parentAclSha256',
  'importerSha256','protectScriptSha256','runtime','modules','workingDisks','sourceNamespaceMappings','managementNetwork')
 Assert-ColdInteger $policy.version 2 2;Assert-Import ($policy.profile -ceq 'closed-current-composite-source-q-v1' -and
  $policy.purpose -ceq $h.purpose -and $policy.hostUuid -ceq $h.hostUuid -and $policy.principalSid -ceq $h.principalSid -and
  $Owner.PrincipalSid -ceq $h.principalSid -and $policy.importerSha256 -ceq $h.importerSha256 -and $policy.protectScriptSha256 -ceq $h.protectScriptSha256)
 Assert-ColdDigest $policy.parentAclSha256
 Assert-ColdSourceNamespacePolicy $policy.sourceNamespaceMappings
 $expectedParent=ConvertTo-ColdBytes $h.parent;$actualParent=ConvertTo-ColdBytes $policy.parent
 Assert-Import ([Convert]::ToBase64String($expectedParent) -ceq [Convert]::ToBase64String($actualParent))
 Assert-ColdRuntime $policy.runtime $h.purpose
 Assert-Import ([Convert]::ToBase64String((ConvertTo-ColdBytes $policy.runtime)) -ceq [Convert]::ToBase64String((ConvertTo-ColdBytes $h.runtime)))
 # Authenticate the fixed OS module definitions before invoking even the
 # first CIM corroboration. A current host UUID does not authenticate code.
 Initialize-ColdModules $Owner
 $hardware=@(Get-CimInstance -ClassName Win32_ComputerSystemProduct -ErrorAction Stop);Assert-Import ($hardware.Count -eq 1)
 $Owner.Observations.Add($hardware[0]);Assert-Import (([Guid]$hardware[0].UUID).ToString('D').ToLowerInvariant() -ceq $h.hostUuid)
 Assert-Import ($null -eq $policy.managementNetwork)
 Initialize-HyperVRestoreParentNative
 $parent=[pscustomobject]@{Expected=$h.parent;Native=[GaiaHyperVRestoreDirectory]::new();Acl=$null;OpenEntered=$true;OpenReturned=$false}
 $Owner.ColdParent=$parent;$parent.Native.Open($h.parent.path);$parent.OpenReturned=$true
 $parent.Acl=Get-HyperVRestoreParentAcl $h.parent.path $Owner.PrincipalSid;Assert-ColdParent $Owner
}

function Read-ColdCommand($Owner){
 Assert-Import (-not $Owner.Closed -and $Owner.Deadline.Elapsed.TotalHours -lt 2)
 $packet=Read-ColdPacket $Owner;Assert-Import ($packet.Tag -eq 1)
 $row=Read-ColdJson $packet.Body $null
 foreach($name in @('version','phase','sequence','operationId','claimSha256')){Assert-Import (@($row.PSObject.Properties.Name) -ccontains $name)}
 Assert-ColdInteger $row.version 2 2;Assert-ColdInteger $row.sequence 0 127
 Assert-Import ($row.sequence -eq $Owner.Sequence -and $row.operationId -ceq $Owner.ColdHeader.operationId -and
  $row.claimSha256 -ceq $Owner.ColdHeader.claim.sha256 -and $row.phase -is [string])
 $extra=@()
 switch -CaseSensitive ($row.phase){
  'inspect-source-disks'{} 'copy-working'{} 'create-Q'{} 'assert-original'{}
  'reserve-original-input'{$extra=@('sourceDeploymentInput')}
  'reserve-source-normal-inputs'{$extra=@('references')}
  'collector-begin'{$extra=@('begin','programSha256')}
  'prepare-source-normal-view'{$extra=@('begin','programSha256')}
  'assert-source-normal-phase'{$extra=@('sha256')} 'source-normal-phase-END'{$extra=@('sha256')}
  'reserve-source-phase-execution'{$extra=@('sha256','reference')}
  'execute-source-normal-view'{$extra=@('sha256')}
  'consumer-END'{$extra=@('type','nonce','streamSha256')}
  'close-observations'{}
  default{Assert-Import $false}
 }
 Assert-ColdFields $row (@('version','phase','sequence','operationId','claimSha256')+$extra);return $row
}

function Invoke-ColdCreateOriginal($Owner,[string]$Phase){
 Assert-ColdParent $Owner;Assert-ColdModules $Owner
 $source=$Owner.ColdHeader.purpose -ceq 'source-Q'
 Assert-Import (($source -and $Phase -ceq 'create-Q' -and $Owner.ColdPhase -ceq 'source-copied') -or
  (-not $source -and $Phase -ceq 'create-R' -and $Owner.ColdPhase -ceq 'imported-off'))

 Assert-Import ($Owner.ColdSelectedWorking.Count -ge 1 -and $null -ne $Owner.ColdGeometry)
 $clean=Open-ColdCleanImage $Owner;New-ColdOriginalVm $Owner $clean
 Attach-ColdSelectedWorkingDisks $Owner

 # Sample immutable BIRTH content and actual Off VM associations BEFORE this
 # SAME new VM is booted. Subsequent files remain original-owned, but active
 # VHD content is not falsely rehashed as immutable birth data.
 $native=New-ColdActualBirthObservation $Owner
 Start-ColdOriginalVm $Owner;Bind-ColdOriginalGuest $Owner
 Assert-ColdLiveOriginal $Owner
 $Owner.ColdPhase='guest-bound'
 $ids=[Collections.Generic.List[string]]::new();$ids.Add($native.vmId)
 $files=@($native.files)

 $expected=$Owner.ColdGeometry.stagedInputFiles+$Owner.ColdGeometry.observationDisks+$Owner.ColdGeometry.engineDisks+1

 Assert-Import ($files.Count -eq $expected)
 Write-ColdNativeObservation $Owner $Phase ([ordered]@{vmIds=$ids.ToArray();files=$files}) $native
}

function Assert-ColdSourceExecutionPhaseObservation($Owner,$Value){
 Assert-ColdFields $Value @('version','profile','phase','operationId','sourceCutSha256','sourceImagesSha256','actualNativeBirthBindingSha256',
  'bootId','invocationId','controlGroup','systemdExecTask','child','stdout','stderr','journal')
 Assert-ColdInteger $Value.version 1 1
 Assert-Import ($Value.profile -ceq 'gaia-original-cold-native-execution-phase-v1' -and $Value.phase -ceq 'configuration-replay' -and
  $Value.operationId -ceq $Owner.ColdHeader.operationId -and $Value.sourceCutSha256 -ceq $Owner.ColdHeader.sourceCutSha256 -and
  $Value.sourceImagesSha256 -ceq $Owner.ColdHeader.sourceImagesSha256 -and $Value.actualNativeBirthBindingSha256 -ceq $Owner.ColdNative.nativeBindingSha256)
 Assert-ColdUuid $Value.bootId
 Assert-Import ($Value.invocationId -is [string] -and $Value.invocationId -cmatch '^[0-9a-f]{32}$' -and
  $Value.controlGroup -ceq '/system.slice/gaia-cold-recovery-bootstrap.service' -and $null -eq $Value.journal)
 Assert-ColdFields $Value.systemdExecTask @('pid','startTimeTicks');Assert-ColdInteger $Value.systemdExecTask.pid 1 2147483647
 Assert-ColdFields $Value.child @('pid','ppid','startTimeTicks','mountNamespaceId')
 Assert-ColdInteger $Value.child.pid 1 2147483647;Assert-ColdInteger $Value.child.ppid 1 2147483647
 Assert-Import ($Value.child.ppid -eq $Value.systemdExecTask.pid -and $Value.child.pid -ne $Value.systemdExecTask.pid -and
  $Value.child.mountNamespaceId -is [string] -and $Value.child.mountNamespaceId -cmatch '^mnt:\[[1-9][0-9]{0,29}\]$')
 foreach($task in @($Value.systemdExecTask,$Value.child)){
  Assert-Import ($task.startTimeTicks -is [string] -and $task.startTimeTicks -cmatch '^[1-9][0-9]{0,29}$')
 }
 foreach($pipe in @($Value.stdout,$Value.stderr)){
  Assert-ColdFields $pipe @('kind','dev','ino');Assert-Import ($pipe.kind -ceq 'pipe')
  foreach($name in @('dev','ino')){Assert-Import ($pipe.$name -is [string] -and $pipe.$name -cmatch '^(0|[1-9][0-9]{0,29})$')}
 }
}

function Prepare-ColdOriginalSourceNormalView($Owner,$Command){
 Assert-ColdLiveOriginal $Owner
 Assert-Import ($Owner.ColdHeader.purpose -ceq 'source-Q')
 Assert-Import ($Owner.ColdHeader.purpose -ceq 'source-Q' -and $Owner.ColdSourceNormalReturned -and
  -not $Owner.ColdSourcePhaseEntered -and -not $Owner.ColdCollectorActive)
 Assert-ColdDigest $Command.programSha256;Assert-Import ($null -eq $Command.begin.expectedStatePolicySha256)
 Assert-Import ($Command.begin.purpose -ceq 'source-Q' -and $Command.begin.actualNativeBindingSha256 -ceq $Owner.ColdNative.nativeBindingSha256)
 $Owner.ColdSourcePhaseEntered=$true
 $Owner.ColdSourceBeginNonce=$Command.begin.nonce
 Send-ColdGuestControl $Owner ([ordered]@{phase='prepare-source-normal-view';begin=$Command.begin;programSha256=$Command.programSha256})
 $reply=Read-ColdGuestControl $Owner @('phase','nonce','nativeBindingSha256','observation')
 Assert-Import ($reply.phase -ceq 'prepare-source-normal-view' -and $reply.nonce -ceq $Command.begin.nonce -and
  $reply.nativeBindingSha256 -ceq $Owner.ColdNative.nativeBindingSha256)
 Assert-ColdSourceExecutionPhaseObservation $Owner $reply.observation
 $Owner.ColdSourcePhaseObservation=$reply.observation;$Owner.ColdSourcePhaseSha256=Get-ImportSha (ConvertTo-ColdBytes $reply.observation)
 $Owner.ColdSourcePhaseReturned=$true;Assert-ColdLiveOriginal $Owner
 Write-ColdReply $Owner 'prepare-source-normal-view' @{observation=$reply.observation;observationSha256=$Owner.ColdSourcePhaseSha256}
}

function Assert-ColdOriginalSourceNormalPhase($Owner,$Command,[bool]$Final=$false){
 Assert-ColdLiveOriginal $Owner
 Assert-Import ($Owner.ColdHeader.purpose -ceq 'source-Q')
 Assert-Import ($Owner.ColdSourcePhaseEntered -and $Owner.ColdSourcePhaseReturned -and -not $Owner.ColdSourcePhaseEnded -and
  $Command.sha256 -ceq $Owner.ColdSourcePhaseSha256 -and -not $Owner.ColdCollectorActive)
 Assert-ColdSourceExecutionPhaseObservation $Owner $Owner.ColdSourcePhaseObservation
 if($Final){Assert-Import ($Owner.ColdSourcePhaseInputReturned -and $null -ne $Owner.ColdSourcePhaseInputInstalled)}
 $phase=if($Final){'source-normal-phase-END'}else{'assert-source-normal-phase'}
 Send-ColdGuestControl $Owner ([ordered]@{phase=$phase;sha256=$Owner.ColdSourcePhaseSha256})
 $reply=Read-ColdGuestControl $Owner @('phase','sha256')
 Assert-Import ($reply.phase -ceq $phase -and $reply.sha256 -ceq $Owner.ColdSourcePhaseSha256)
 Assert-ColdLiveOriginal $Owner
 Assert-Import ($Owner.ColdHeader.purpose -ceq 'source-Q')
 if($Final){$Owner.ColdSourcePhaseEnded=$true}
 Write-ColdReply $Owner $phase @{sha256=$Owner.ColdSourcePhaseSha256}
}

function Receive-ColdOriginalSourcePhaseExecution($Owner,$Command){
 Assert-ColdLiveOriginal $Owner
 Assert-Import ($Owner.ColdHeader.purpose -ceq 'source-Q')
 Assert-Import ($Owner.ColdSourcePhaseReturned -and -not $Owner.ColdSourcePhaseEnded -and
  -not $Owner.ColdSourcePhaseInputEntered -and -not $Owner.ColdCollectorActive -and
  $Command.sha256 -ceq $Owner.ColdSourcePhaseSha256)
 $reference=$Command.reference;Assert-ColdFields $reference @('bytes','sha256')
 Assert-ColdInteger $reference.bytes 1 1048576;Assert-ColdDigest $reference.sha256
 $Owner.ColdSourcePhaseInputEntered=$true
 Send-ColdGuestControl $Owner ([ordered]@{phase='reserve-source-phase-execution';sha256=$Command.sha256;reference=$reference})
 $reserved=Read-ColdGuestControl $Owner @('phase','sha256','reference','parent','nativeBindingSha256')
 Assert-Import ($reserved.phase -ceq 'reserve-source-phase-execution' -and $reserved.sha256 -ceq $Command.sha256 -and
  $reserved.nativeBindingSha256 -ceq $Owner.ColdNative.nativeBindingSha256 -and
  (Get-ImportSha (ConvertTo-ColdBytes $reserved.reference)) -ceq (Get-ImportSha (ConvertTo-ColdBytes $reference)))
 Assert-ColdFields $reserved.parent @('phase','path')
 $role='source-execution-phase';$expected='/run/gaia-recovery/incoming/'+$Owner.ColdHeader.operationId+'/'+$role
 Assert-Import ($reserved.parent.phase -ceq $role -and $reserved.parent.path -ceq $expected -and
  -not $Owner.ColdGuestReservations.ContainsKey($role))
 $Owner.ColdGuestReservations.Add($role,[pscustomobject]@{phase=$role;path=$expected;nativeBindingSha256=$Owner.ColdNative.nativeBindingSha256})
 $directory=New-ColdDirectory $Owner 'source-phase-execution';Assert-ColdSpace $Owner ([long]$reference.bytes)
 $row=[pscustomobject]@{Ordinal=2;Path=($directory.Path+'\execution.bin');Relative='source-phase-execution/execution.bin';Bytes=[long]$reference.bytes;
  Sha256=$reference.sha256;Writer=[GaiaOriginalImportFile]::new();Reader=$null;Native=$null;Authenticated=$false;ReadOpenEntered=$false;ReadOpenReturned=$false}
 $Owner.ColdPayloadFiles.Add($row)
 $row.Writer.Open($row.Path,$true);$row.Native=Get-ImportNativeTuple $row.Writer
 Write-ColdReply $Owner 'reserve-source-phase-execution' @{sha256=$Command.sha256;reference=$reference}
 [long]$offset=0;$hash=[Security.Cryptography.SHA256]::Create()
 try{
  while($offset -lt $row.Bytes){
   Assert-Import ($Owner.Deadline.Elapsed.TotalHours -lt 2)
   $packet=Read-ColdPacket $Owner
   Assert-Import ($packet.Tag -eq 2 -and $packet.Body.Length -ge 13 -and $packet.Body.Length -le 65548 -and (Read-ColdU32 $packet.Body) -eq 2)
   [uint64]$at=0;for($i=4;$i -lt 12;$i++){$at=$at*256+$packet.Body[$i]}
   $count=$packet.Body.Length-12;Assert-Import ($at -eq [uint64]$offset -and $offset+$count -le $row.Bytes)
   $data=[byte[]]::new($count);[Array]::Copy($packet.Body,12,$data,0,$count)
   $row.Writer.Write($data);[void]$hash.TransformBlock($data,0,$count,$null,0);$offset+=$count
  }
  [void]$hash.TransformFinalBlock([byte[]]::new(0),0,0)
  Assert-Import (([BitConverter]::ToString($hash.Hash)).Replace('-','').ToLowerInvariant() -ceq $row.Sha256)
 }finally{$hash.Dispose()}
 $end=Read-ColdPacket $Owner;Assert-Import ($end.Tag -eq 3)
 $body=Read-ColdJson $end.Body @('ordinal','bytes','sha256')
 Assert-Import ($body.ordinal -eq 2 -and $body.bytes -ceq $row.Bytes.ToString([Globalization.CultureInfo]::InvariantCulture) -and $body.sha256 -ceq $row.Sha256)
 Complete-ColdFile $Owner $row
 $copied=Copy-ColdOriginalPayloadFile $Owner $role $row 0
 Send-ColdGuestControl $Owner ([ordered]@{phase='install-source-phase-execution';sha256=$Command.sha256;reference=$reference;file=$copied})
 $reply=Read-ColdGuestControl $Owner @('phase','sha256','reference','nativeBindingSha256','writerCloseReturned','installedFile')
 Assert-Import ($reply.phase -ceq 'source-phase-execution-delivered' -and $reply.sha256 -ceq $Command.sha256 -and
  $reply.nativeBindingSha256 -ceq $Owner.ColdNative.nativeBindingSha256 -and $reply.writerCloseReturned -is [bool] -and $reply.writerCloseReturned -and
  (Get-ImportSha (ConvertTo-ColdBytes $reply.reference)) -ceq (Get-ImportSha (ConvertTo-ColdBytes $reference)))
 $installed=$reply.installedFile;Assert-ColdFields $installed @('path','bytes','sha256','native')
 Assert-Import ($installed.path -ceq '/run/gaia-recovery/original-normal-execution-input.json' -and
  $installed.bytes -eq $reference.bytes -and $installed.sha256 -ceq $reference.sha256)
 $native=$installed.native;Assert-ColdFields $native @('dev','ino','mode','uid','gid','nlink','size','mtimeNs','ctimeNs')
 foreach($name in @('dev','ino','size','mtimeNs','ctimeNs')){Assert-Import ($native.$name -is [string] -and $native.$name -cmatch '^(0|[1-9][0-9]{0,29})$')}
 Assert-Import ($native.mode -eq 33024 -and $native.uid -eq 0 -and $native.gid -eq 0 -and $native.nlink -eq 1 -and
  $native.size -ceq ([long]$reference.bytes).ToString([Globalization.CultureInfo]::InvariantCulture))
 Assert-ColdFileBytes $Owner $row;Assert-ColdLiveOriginal $Owner
 $Owner.ColdSourcePhaseInputInstalled=$installed;$Owner.ColdSourcePhaseInputReturned=$true
 Write-ColdReply $Owner 'source-phase-execution-delivered' @{sha256=$Command.sha256;reference=$reference;installedFile=$installed}
}

function Execute-ColdOriginalSourceNormalView($Owner,$Command){
 Assert-ColdLiveOriginal $Owner
 Assert-Import ($Owner.ColdHeader.purpose -ceq 'source-Q')
 Assert-Import ($Owner.ColdSourcePhaseReturned -and $Owner.ColdSourcePhaseEnded -and $Owner.ColdSourcePhaseInputReturned -and
  -not $Owner.ColdSourcePhaseExecEntered -and -not $Owner.ColdCollectorActive -and $Command.sha256 -ceq $Owner.ColdSourcePhaseSha256)
 $Owner.ColdSourcePhaseExecEntered=$true
 Send-ColdGuestControl $Owner ([ordered]@{phase='execute-source-normal-view';sha256=$Command.sha256})
 $reply=Read-ColdGuestControl $Owner @('phase','sha256','nativeBindingSha256','result','originalChild','writerCloseReturned')
 Assert-Import ($reply.phase -ceq 'execute-source-normal-view' -and $reply.sha256 -ceq $Owner.ColdSourcePhaseSha256 -and
  $reply.nativeBindingSha256 -ceq $Owner.ColdNative.nativeBindingSha256 -and $reply.writerCloseReturned -is [bool] -and $reply.writerCloseReturned)
 Assert-ColdFields $reply.result @('bytes','sha256');Assert-ColdInteger $reply.result.bytes 1 1048576;Assert-ColdDigest $reply.result.sha256
 $child=$reply.originalChild;Assert-ColdFields $child @('pid','exitCode','argvSha256','stdout','stderr')
 Assert-ColdInteger $child.pid 1 2147483647;Assert-ColdInteger $child.exitCode 0 0;Assert-ColdDigest $child.argvSha256
 Assert-Import ($child.pid -eq $Owner.ColdSourcePhaseObservation.child.pid)
 foreach($name in @('stdout','stderr')){
  Assert-ColdFields $child.$name @('bytes','sha256');Assert-ColdInteger $child.$name.bytes 0 1048576;Assert-ColdDigest $child.$name.sha256
 }
 Assert-Import ($child.stderr.bytes -eq 0 -and $child.stderr.sha256 -ceq 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
 Assert-ColdLiveOriginal $Owner
 Assert-Import ($Owner.ColdHeader.purpose -ceq 'source-Q')
 $Owner.ColdSourcePhaseExecResult=$reply;$Owner.ColdSourcePhaseExecReturned=$true
 Write-ColdReply $Owner 'execute-source-normal-view' @{sha256=$Command.sha256;result=$reply.result;originalChild=$child;writerCloseReturned=$true}
}

function Forward-ColdOriginalCollection($Owner,$Command){
 Assert-ColdLiveOriginal $Owner
 Assert-Import ($Owner.ColdOriginalInputReturned -and -not $Owner.ColdCollectorActive -and
  -not $Owner.ColdCollectorComplete -and -not $Owner.ColdConsumerEnd)
 Assert-Import ($Owner.ColdSourcePhaseExecReturned -and
  $Command.begin.nonce -ceq $Owner.ColdSourceBeginNonce)
 Assert-ColdDigest $Command.programSha256
 $Owner.ColdCollectorActive=$true;$Owner.ColdCollectorNonce=$Command.begin.nonce
 Assert-Import ($Owner.ColdCollectorNonce -is [string] -and $Owner.ColdCollectorNonce -cmatch '^[A-Za-z0-9_-]{43}$')
 Send-ColdGuestControl $Owner ([ordered]@{phase='collector-begin';begin=$Command.begin;programSha256=$Command.programSha256})
 $ready=Read-ColdGuestControl $Owner @('phase','nonce','programSha256','nativeBindingSha256')
 Assert-Import ($ready.phase -ceq 'collector-begin' -and $ready.nonce -ceq $Owner.ColdCollectorNonce -and
  $ready.programSha256 -ceq $Command.programSha256 -and $ready.nativeBindingSha256 -ceq $Owner.ColdNative.nativeBindingSha256)
 Write-ColdReply $Owner 'collector-begin' @{}
 # This original COM stream belongs to the pinned bootstrap+collector. Full
 # GCOBS002 membership/count/hash verification is done by BOTH actual guest
 # verifier and independent A consumer; H2 only forwards bounded raw bytes and
 # requires the observed terminal hash before accepting the SAME consumer END.
 while($true){
  Assert-Import ($Owner.Deadline.Elapsed.TotalHours -lt 2)
  $length=Read-ColdU32 (Read-ColdGuestExactly $Owner 4)
  Assert-Import ($length -gt 1 -and $length -le 131072)
  $raw=Read-ColdGuestExactly $Owner ([int]$length)
  if($raw[0] -eq 2){
   Assert-Import ($raw.Length -le 65537 -and $Owner.ColdBulkBytes+$raw.Length-1 -le 16777216)
   $body=[byte[]]::new($raw.Length-1);[Array]::Copy($raw,1,$body,0,$body.Length)
   $Owner.ColdBulkBytes+=$body.Length;Write-ColdPacket $Owner 2 $body
   continue
  }
  Assert-Import ($raw[0] -eq 1 -and $Owner.ColdGuestReplyCount -lt 128 -and
   $Owner.ColdGuestReplyBytes+$raw.Length-1 -le 1048576)
  $Owner.ColdGuestReplyCount++;$Owner.ColdGuestReplyBytes+=$raw.Length-1
  $body=[byte[]]::new($raw.Length-1);[Array]::Copy($raw,1,$body,0,$body.Length)
  $complete=Read-ColdJson $body @('phase','nonce','wireBytes','streamSha256')
  Assert-ColdGuestWorkflowRecord $Owner 'output' $complete.phase $body.Length ($Owner.ColdGuestReplyCount-1)
  Assert-ColdDigest $complete.streamSha256;Assert-ColdInteger $complete.wireBytes 8 16777216
  Assert-Import ($complete.phase -ceq 'collection-complete' -and $complete.nonce -ceq $Owner.ColdCollectorNonce -and
   $complete.wireBytes -eq $Owner.ColdBulkBytes)
  $Owner.ColdCollectorStreamSha256=$complete.streamSha256;$Owner.ColdCollectorComplete=$true
  return
 }
}

function Complete-ColdOriginalConsumer($Owner,$Command){
 Assert-ColdLiveOriginal $Owner
 Assert-Import ($Owner.ColdCollectorActive -and $Owner.ColdCollectorComplete -and -not $Owner.ColdConsumerEnd -and
  $Command.type -ceq 'consumer-end' -and $Command.nonce -ceq $Owner.ColdCollectorNonce -and
  $Command.streamSha256 -ceq $Owner.ColdCollectorStreamSha256)
 Send-ColdGuestControl $Owner ([ordered]@{phase='consumer-END';version=2;type='consumer-end';nonce=$Command.nonce;streamSha256=$Command.streamSha256})
 $settled=Read-ColdGuestControl $Owner @('phase','nonce','streamSha256','collector','postgres','redis')
 Assert-Import ($settled.phase -ceq 'consumer-END' -and $settled.nonce -ceq $Command.nonce -and $settled.streamSha256 -ceq $Command.streamSha256)
 foreach($name in @('collector','postgres','redis')){
  $child=$settled.$name;Assert-ColdFields $child @('pid','exitCode','argvSha256','stdout','stderr')
  Assert-ColdInteger $child.pid 1 2147483647;Assert-ColdInteger $child.exitCode 0 0;Assert-ColdDigest $child.argvSha256
  foreach($pipe in @('stdout','stderr')){Assert-ColdFields $child.$pipe @('bytes','sha256');Assert-ColdInteger $child.$pipe.bytes 0 16777216;Assert-ColdDigest $child.$pipe.sha256}
 }

 $Owner.Observations.Add($settled);$Owner.ColdGuestSettlement=$settled
 $Owner.ColdCollectorActive=$false;$Owner.ColdConsumerEnd=$true;$Owner.ColdPhase='source-consumed'
 Write-ColdReply $Owner 'consumer-END' @{}
}

function Complete-ColdOriginalHandle($File){
 Assert-Import ($null -ne $File -and ($File -is [GaiaOriginalImportFile] -or
  $File -is [GaiaHyperVRestoreDirectory]))
 if($File.CloseEntered){Assert-Import ($File.CloseReturned -and $File.CloseSucceeded);return}
 $File.CloseOriginal();Assert-Import ($File.CloseEntered -and $File.CloseReturned -and $File.CloseSucceeded)
}

function Close-ColdSourceObservations($Owner){
 Assert-ColdLiveOriginal $Owner;Assert-ColdDefinitions $Owner
 Assert-Import ($Owner.ColdHeader.purpose -ceq 'source-Q' -and $Owner.ColdConsumerEnd -and
  $Owner.ColdCollectorComplete -and -not $Owner.ColdCollectorActive -and $Owner.ColdPhase -ceq 'source-consumed' -and
  $null -ne $Owner.ColdGuestSettlement -and -not $Owner.ColdObservationCloseEntered)
 $Owner.ColdObservationCloseEntered=$true
 Send-ColdGuestControl $Owner ([ordered]@{phase='close-observations';nonce=$Owner.ColdCollectorNonce;
  streamSha256=$Owner.ColdCollectorStreamSha256})
 $closed=Read-ColdGuestControl $Owner @('phase','nonce','streamSha256','closedChildren','closedMounts','closedSockets','closedFiles')
 Assert-Import ($closed.phase -ceq 'observations-closed' -and $closed.nonce -ceq $Owner.ColdCollectorNonce -and
  $closed.streamSha256 -ceq $Owner.ColdCollectorStreamSha256)
 # These are diagnostic lifetime totals, not concurrent FD reservations or authority.
 # Actual fixed guest owners verify EVERY original close; an already closed
 # discovery/log FD legitimately contributes beyond RLIMIT_NOFILE over time.
 foreach($field in @('closedChildren','closedMounts','closedSockets','closedFiles')){Assert-ColdInteger $closed.$field 1 9007199254740991}
 Assert-Import ($Owner.ColdPipeBuffer.Length -eq 0)
 $Owner.Observations.Add($closed)
 # The fixed guest has settled its SAME engine/process/pipes/mount/FD objects.
 # Close the SAME original COM handle once, then request only normal shutdown
 # of THIS original newly born Q. Neither acknowledgement alone proves Off.
 $Owner.ColdPipe.AssertProtected($Owner.PrincipalSid);$Owner.ColdPipe.CloseOriginal()
 Assert-Import ($Owner.ColdPipe.CloseReturned -and $Owner.ColdPipe.CloseSucceeded)
 Stop-ColdOriginalQuarantine $Owner
 foreach($attempt in $Owner.ColdJobAttempts){Assert-Import (Observe-ColdOriginalJob $Owner $attempt)}
 foreach($enumeration in $Owner.ColdSourceEnumerators){
  Assert-Import ($enumeration.End -and ($enumeration.KnownEmpty -or
   ($enumeration.CloseEntered -and $enumeration.CloseReturned -and $enumeration.CloseSucceeded)))
 }
 foreach($held in $Owner.ColdOriginals){Complete-ColdOriginalHandle $held.File}
 for($i=$Owner.ColdSourceDirectories.Count-1;$i -ge 0;$i--){Complete-ColdOriginalHandle $Owner.ColdSourceDirectories[$i].Native}
 for($i=$Owner.ColdMounts.Count-1;$i -ge 0;$i--){
  $mount=$Owner.ColdMounts[$i]
  Assert-Import ($mount.Returned -and -not $mount.DismountEntered -and $mount.Actual.Attached)
  Assert-ColdFileBytes $Owner $mount.File
  $mount.DismountEntered=$true;Dismount-VHD -Path $mount.File.Path -ErrorAction Stop;$mount.DismountReturned=$true
  $actual=Get-VHD -Path $mount.File.Path -ErrorAction Stop;$Owner.Observations.Add($actual)
  Assert-Import (-not $actual.Attached -and $actual.Path.Equals($mount.File.Path,[StringComparison]::OrdinalIgnoreCase))
  Assert-ColdFileBytes $Owner $mount.File
 }
 foreach($row in @($Owner.ColdFiles)+@($Owner.ColdPayloadFiles)){
  Assert-Import ($row.Authenticated -and $null -ne $row.Reader)
  if($null -ne $row.Writer){Complete-ColdOriginalHandle $row.Writer}
  Complete-ColdOriginalHandle $row.Reader
 }
 foreach($reader in $Owner.Files){Complete-ColdOriginalHandle $reader}
 foreach($metadata in $Owner.ColdMetadataFiles){
  Assert-Import ($metadata.Sent -and $metadata.ReadReturned)
  Complete-ColdOriginalHandle $metadata.Writer;Complete-ColdOriginalHandle $metadata.Reader
 }
 for($i=$Owner.Directories.Count-1;$i -ge 0;$i--){
  Assert-Import ($Owner.Directories[$i].CreateReturned -and $null -ne $Owner.Directories[$i].Native)
  Complete-ColdOriginalHandle $Owner.Directories[$i].Native
 }
 foreach($module in $Owner.Modules){
  $module|Add-Member -NotePropertyName CloseEntered -NotePropertyValue $true
  $module|Add-Member -NotePropertyName CloseReturned -NotePropertyValue $false
  $module.File.Close();$module.CloseReturned=$true;Complete-ColdOriginalHandle $module.Native
 }
 foreach($definition in $Owner.ColdDefinitionFiles){Complete-ColdOriginalHandle $definition.File}
 Complete-ColdOriginalHandle $Owner.ColdParent.Native
 $Owner.ColdObservationCloseReturned=$true;$Owner.Closed=$true
 Write-ColdReply $Owner 'close-observations' @{observationsClosed=$true}
 # A explicitly ends the SAME original SSH stdin after accepting the terminal
 # reply. Missing/foreign trailing input cannot become a natural success exit.
 Assert-Import ($Owner.Input.ReadByte() -eq -1 -and $Owner.Deadline.Elapsed.TotalHours -lt 2)
}

function Invoke-ColdOriginal($Owner){
 Assert-Import ([object]::ReferenceEquals($script:ColdImportOwner,$Owner))
 Read-ColdHeader $Owner
 Assert-Import ($Owner.ColdHeader.purpose -ceq 'source-Q')
 . (Open-ColdDefinitions $Owner)
 Assert-ColdDefinitions $Owner;Assert-ColdPolicy $Owner
 Receive-ColdInputFiles $Owner
 while(-not $Owner.Closed){
  Assert-ColdDefinitions $Owner;Assert-ColdParent $Owner;Assert-ColdModules $Owner
  $command=Read-ColdCommand $Owner
  switch -CaseSensitive ($command.phase){
   'inspect-source-disks'{Inspect-ColdSourceDisks $Owner}
   'copy-working'{Assert-Import ($Owner.ColdPhase -ceq 'source-inspected');Copy-ColdSelectedWorkingDisks $Owner;$Owner.ColdPhase='source-copied';Write-ColdReply $Owner 'copy-working' @{}}
   'create-Q'{Invoke-ColdCreateOriginal $Owner 'create-Q'}
   'assert-original'{Assert-ColdLiveOriginal $Owner;Write-ColdNativeObservation $Owner 'assert-original' $null $Owner.ColdNative}
   'reserve-original-input'{Reserve-ColdOriginalSourceRuntime $Owner $command}
   'reserve-source-normal-inputs'{Reserve-ColdOriginalSourceNormalInputs $Owner $command}
   'prepare-source-normal-view'{Prepare-ColdOriginalSourceNormalView $Owner $command}
   'assert-source-normal-phase'{Assert-ColdOriginalSourceNormalPhase $Owner $command}
   'source-normal-phase-END'{Assert-ColdOriginalSourceNormalPhase $Owner $command $true}
   'reserve-source-phase-execution'{Receive-ColdOriginalSourcePhaseExecution $Owner $command}
   'execute-source-normal-view'{Execute-ColdOriginalSourceNormalView $Owner $command}
   'collector-begin'{Forward-ColdOriginalCollection $Owner $command}
   'consumer-END'{Complete-ColdOriginalConsumer $Owner $command}
   'close-observations'{Close-ColdSourceObservations $Owner}
   default{Assert-Import $false}
  }
 }
}
if($Cold -and $MyInvocation.InvocationName -ne '.'){
 Set-StrictMode -Version Latest;$ErrorActionPreference='Stop'
 Assert-Import ($null -eq $script:ColdImportOwner)
 $entry=New-ColdImportOwner;$script:ColdImportOwner=$entry
 try{Invoke-ColdOriginal $entry}catch{$first=$_;Hold-Import $entry $first}
}
