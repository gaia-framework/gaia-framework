#Requires -Version 5.1
[CmdletBinding()]
param([switch]$Run,[switch]$ExecutionCapture)
# Import remains inert. These are the original physical source owners; the
# current execution mode covers only its dedicated machine-data participant.
$script:HyperVRecoveryRoot = 'C:\ProgramData\GAIA\Recovery'
$script:HyperVRecoveryOwners = [System.Collections.Generic.HashSet[object]]::new()
$script:HyperVRecoveryEntry = $null
$script:HyperVExecutionCapture = [bool]$ExecutionCapture

function Assert-HyperVRecoveryFields($Value,[string[]]$Fields) {
 if($null -eq $Value -or $Value -isnot [pscustomobject]){throw 'Exact recovery record required'}
 $names=@($Value.PSObject.Properties.Name)
 if($names.Count -ne $Fields.Count){throw 'Recovery record membership differs'}
 foreach($field in $Fields){if(@($names|Where-Object{$_ -ceq $field}).Count -ne 1){throw 'Recovery record field differs'}}
}

function Assert-HyperVRecoveryDigest($Value) {
 if($Value -isnot [string] -or $Value -cnotmatch '^[a-f0-9]{64}$'){throw 'Canonical recovery digest required'}
}

function Assert-HyperVRecoveryUuid($Value) {
 if($Value -isnot [string] -or $Value -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'){
  throw 'Canonical recovery UUID required'
 }
}

function Assert-HyperVRecoveryLocalPath($Path) {
 if($Path -isnot [string] -or $Path.Length -lt 4 -or $Path.Length -gt 32760 -or
  $Path -cnotmatch '^[A-Za-z]:\\' -or $Path.Contains('/') -or $Path.Substring(2).Contains(':') -or
  $Path -match '[\x00-\x1f\x7f]' -or $Path.Contains('\\\\') -or $Path.EndsWith('\') -or
  -not [IO.Path]::GetFullPath($Path).Equals($Path,[StringComparison]::OrdinalIgnoreCase)){
  throw 'Canonical local recovery path required'
 }
 foreach($part in $Path.Substring(3).Split('\')){
  if(-not $part -or $part -eq '.' -or $part -eq '..' -or $part.EndsWith('.') -or $part.EndsWith(' ') -or
   $part -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)'){throw 'Recovery path component refused'}
 }
}

function Assert-HyperVRecoveryProtectedPath([string]$Path,[string]$PrincipalSid) {
 Assert-HyperVRecoveryLocalPath $Path
 $principal=[Security.Principal.SecurityIdentifier]::new($PrincipalSid)
 $allowed=@($principal.Value,'S-1-5-18','S-1-5-32-544')
 $current=$Path
 while($true){
  $item=Get-Item -LiteralPath $current -Force -ErrorAction Stop
  if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'Recovery reparse path refused'}
  $acl=Get-Acl -LiteralPath $current -ErrorAction Stop
  $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
  # OS ancestors may belong to TrustedInstaller; leaf definitions must belong
  # to the independently enrolled principal or the system/admin installation.
  $installer=[Security.Principal.NTAccount]::new('NT SERVICE','TrustedInstaller').Translate([Security.Principal.SecurityIdentifier]).Value
  if($allowed -cnotcontains $owner -and ($current -ceq $Path -or $owner -cne $installer)){throw 'Recovery path owner differs'}
  $isLeaf=$current.Equals($Path,[StringComparison]::OrdinalIgnoreCase)
  $danger=[Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership -bor
   [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles
  if($isLeaf){$danger=$danger -bor [Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Modify}
  foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
   if(($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -ne 0){continue}
   if($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and
    $allowed -cnotcontains $rule.IdentityReference.Value -and $rule.IdentityReference.Value -cne $installer -and
    ($rule.FileSystemRights -band $danger) -ne 0){throw 'Recovery path permits foreign mutation'}
  }
  $parent=[IO.Path]::GetDirectoryName($current)
  if(-not $parent){break};$current=$parent
 }
}

function Get-HyperVRestoreParentAcl([string]$Path,[string]$PrincipalSid) {
 Assert-HyperVRecoveryProtectedPath $Path $PrincipalSid
 $item=Get-Item -LiteralPath $Path -Force -ErrorAction Stop
 if(-not $item.PSIsContainer){throw 'Original restore directory required'}
 $acl=Get-Acl -LiteralPath $Path -ErrorAction Stop
 $allowed=@($PrincipalSid,'S-1-5-18','S-1-5-32-544')
 if(-not $acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $PrincipalSid){
  throw 'Private original restore parent DACL/owner required'
 }
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  if($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $allowed -cnotcontains $rule.IdentityReference.Value){
   throw 'Original restore parent permits a foreign principal'
  }
 }
 return $acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Owner -bor
  [Security.AccessControl.AccessControlSections]::Group -bor [Security.AccessControl.AccessControlSections]::Access)
}

function Initialize-HyperVRestoreParentNative {
 if('GaiaHyperVRestoreDirectory' -as [type]){return}
 Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public sealed class GaiaHyperVRestoreDirectory {
 [StructLayout(LayoutKind.Sequential)] public struct Info {
  public uint Attributes,CreationLow,CreationHigh,AccessLow,AccessHigh,WriteLow,WriteHigh,Volume,SizeHigh,SizeLow,Links,FileHigh,FileLow;
 }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern IntPtr CreateFileW(string p,uint a,uint s,IntPtr x,uint c,uint f,IntPtr t);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(IntPtr h,out Info info);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern uint GetFinalPathNameByHandleW(IntPtr h,StringBuilder b,uint n,uint f);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr h);
 public IntPtr Handle=IntPtr.Zero;
 public bool Entered,Returned,CloseEntered,CloseReturned,CloseSucceeded;
 public Exception First;
 Exception Error(string stage){var error=new Win32Exception(Marshal.GetLastWin32Error(),stage);if(First==null)First=error;return error;}
 public void Open(string path){
  if(Entered)throw new InvalidOperationException("ORIGINAL_DIRECTORY_OPEN_ONCE");Entered=true;
  // FILE_LIST_DIRECTORY adds a data-access right. A metadata-only handle does
  // not participate in NTFS share checks and cannot hold off directory renames.
  const uint listDirectory = 0x00000001, readAttributes = 0x00000080, readControl = 0x00020000;
  Handle=CreateFileW(@"\\?\"+path,listDirectory|readAttributes|readControl,1,IntPtr.Zero,3,0x02200000,IntPtr.Zero);Returned=true;
  if(Handle==IntPtr.Zero||Handle==new IntPtr(-1))throw Error("ORIGINAL_DIRECTORY_OPEN_REFUSED");
  var info=Read();if((info.Attributes&0x410)!=0x10||info.Links==0)throw new InvalidOperationException("ORIGINAL_DIRECTORY_TYPE_REFUSED");
 }
 void Live(){if(!Returned||CloseEntered||Handle==IntPtr.Zero||Handle==new IntPtr(-1))throw new InvalidOperationException("ORIGINAL_DIRECTORY_UNAVAILABLE");}
 public Info Read(){Live();Info info;if(!GetFileInformationByHandle(Handle,out info))throw Error("ORIGINAL_DIRECTORY_INFO_REFUSED");return info;}
 public string CurrentPath(){Live();var value=new StringBuilder(32768);uint count=GetFinalPathNameByHandleW(Handle,value,(uint)value.Capacity,0);if(count==0||count>=value.Capacity)throw Error("ORIGINAL_DIRECTORY_PATH_REFUSED");return value.ToString();}
 public void CloseOriginal(){
  Live();CloseEntered=true;CloseSucceeded=CloseHandle(Handle);CloseReturned=true;
  if(!CloseSucceeded)throw Error("ORIGINAL_DIRECTORY_CLOSE_REFUSED");
 }
}
'@
}

function Get-HyperVRecoveryCurrentSettings($Vm) {
 if($Vm -isnot [Microsoft.HyperV.PowerShell.VirtualMachine]){throw 'Actual original VM object required'}
 $id=$Vm.Id.ToString('D').ToLowerInvariant();Assert-HyperVRecoveryUuid $id
 $systems=@(Get-CimInstance -Namespace root/virtualization/v2 -ClassName Msvm_ComputerSystem -Filter ("Name='"+$id+"'") -ErrorAction Stop)
 if($systems.Count -ne 1 -or $systems[0].Name -cne $id -or $systems[0].ElementName -cne $Vm.Name){throw 'Current VM CIM identity differs'}
 $settings=@(Get-CimAssociatedInstance -InputObject $systems[0] -Association Msvm_SettingsDefineState -ResultClassName Msvm_VirtualSystemSettingData -ErrorAction Stop|
  Where-Object{$_.VirtualSystemType -ceq 'Microsoft:Hyper-V:System:Realized'})
 if($settings.Count -ne 1 -or -not $settings[0].ConfigurationID -or $null -eq $settings[0].CreationTime){throw 'Exactly one actual realized VM configuration required'}
 return $settings[0]
}

function Assert-HyperVExecutionCaptureTopology($Value) {
    Assert-HyperVRecoveryFields $Value @('version','profile','operationId','sourceIdentitySha256','hostUuid','principalSid',
        'selectionSha256','originalSha256','sources','resources','protectedResources','writers','managementOwners','modules','capture')
    Assert-HyperVRecovery ($Value.version -is [int] -and $Value.version -eq 3 -and
        $Value.profile -ceq 'gaia-current-execution-source-capture-v1')
    Assert-HyperVRecoveryUuid $Value.operationId; Assert-HyperVRecoveryDigest $Value.sourceIdentitySha256
    Assert-HyperVRecovery ($Value.sources -is [array] -and $Value.sources.Count -eq 1)
    Assert-HyperVRecoveryTemplateRows $Value.sources @('id','configurationId','creationTime','disks','nics') 1
    $source=$Value.sources[0];Assert-HyperVRecoveryUuid $source.id
    Assert-HyperVRecovery ($source.disks -is [array] -and $source.disks.Count -ge 1 -and $source.disks.Count -le 32)
    Assert-HyperVRecoveryTemplateRows $source.disks @('controllerType','controllerNumber','controllerLocation','path','volume','fileId','created','diskIdentifier') 32
    # Match the maintained original native NIC consumer exactly: a complete
    # zero-to-sixteen census, with id/MAC rows, then original actual-object
    # identity and all-NIC disconnection checks at acquisition/exclusion.
    Assert-HyperVRecovery ($source.nics -is [array] -and $source.nics.Count -le 16)
    foreach($nic in $source.nics){Assert-HyperVRecoveryFields $nic @('id','macAddress')}
    Assert-HyperVRecovery ($Value.resources -is [array] -and $Value.resources.Count -eq 1)
    $resource=$Value.resources[0]
    Assert-HyperVRecoveryFields $resource @('reference','physicalIdentity','incarnation','component','vmId','diskFileIds')
    Assert-HyperVRecovery ($resource.component -ceq 'machine-data' -and $resource.vmId -ceq $source.id -and
        $resource.diskFileIds -is [array] -and $resource.diskFileIds.Count -eq $source.disks.Count)
    $diskIds=@($source.disks|ForEach-Object{$_.fileId})
    Assert-HyperVRecovery (@($diskIds|Select-Object -Unique).Count -eq $diskIds.Count -and
        @($resource.diskFileIds|Select-Object -Unique).Count -eq $diskIds.Count)
    foreach($id in $diskIds){Assert-HyperVRecovery ($resource.diskFileIds -ccontains $id)}
    # These are actual OTHER local native resources only. A/Azure/backend/Blob
    # custody belongs to their original owners in the composite capture; no
    # fictitious local control-plane/catalog/key-custody VM is accepted here.
    Assert-HyperVRecovery ($Value.protectedResources -is [array] -and $Value.protectedResources.Count -le 64)
    foreach($row in $Value.protectedResources){
        Assert-HyperVRecoveryFields $row @('reference','physicalIdentity','incarnation','kind','role','component',
            'vmId','configurationId','creationTime','path','volume','fileId','created','diskIdentifier')
        Assert-HyperVRecovery ($row.role -ceq 'protected' -and $row.vmId -cne $source.id)
    }
    Assert-HyperVRecovery ($Value.writers -is [array] -and $Value.writers.Count -eq 2)
    $domains=@('machines','privileged-control')
    for($index=0;$index -lt 2;$index++){
        $row=$Value.writers[$index];Assert-HyperVRecoveryFields $row @('domain','bindings')
        Assert-HyperVRecovery ($row.domain -ceq $domains[$index] -and $row.bindings -is [array] -and
            $row.bindings.Count -ge 1 -and $row.bindings.Count -le 256)
        foreach($writer in $row.bindings){
            Assert-HyperVRecoveryFields $writer @('reference','vmId')
            Assert-HyperVRecovery ($writer.vmId -ceq $source.id -or ($index -eq 1 -and
                $writer.vmId -ceq ('host:'+$Value.principalSid)))
        }
    }
}

function Assert-HyperVRecovery([bool]$Condition) {
    if (-not $Condition) { throw 'Closed Hyper-V recovery prerequisite or operation refused' }
}

function Get-HyperVRecoverySha([byte[]]$Bytes) {
    $hash = [System.Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($hash.ComputeHash($Bytes))).Replace('-', '').ToLowerInvariant() }
    finally { $hash.Dispose() }
}

function ConvertTo-HyperVRecoveryBytes($Value) {
    return [System.Text.UTF8Encoding]::new($false, $true).GetBytes(($Value | ConvertTo-Json -Depth 24 -Compress))
}

function Assert-HyperVRecoveryOwner($Owner) {
    Assert-HyperVRecovery ($script:HyperVRecoveryOwners.Contains($Owner) -and -not $Owner.Closed -and -not $Owner.Refused)
}

function Assert-HyperVRecoveryProperties($Object, [string[]]$Names) {
    foreach ($name in $Names) { Assert-HyperVRecovery ($null -ne $Object.PSObject.Properties[$name]) }
}

function Assert-HyperVExecutionSourceLocalPath([string]$Path) {
    Assert-HyperVRecovery ($Path -cmatch '^[A-Za-z]:\\' -and $Path.Length -le 1024)
    Assert-HyperVRecovery (-not $Path.Substring(2).Contains(':'))
    Assert-HyperVRecovery ([IO.Path]::GetFullPath($Path).Equals($Path, [StringComparison]::OrdinalIgnoreCase))
    Assert-HyperVRecovery ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($Path)).DriveFormat -ceq 'NTFS')
    Assert-HyperVRecovery ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($Path)).DriveType -eq [IO.DriveType]::Fixed)
    $current = $Path; $depth = 0
    while ($current) {
        Assert-HyperVRecovery (++$depth -le 32)
        $item = Get-Item -LiteralPath $current -Force -ErrorAction Stop
        Assert-HyperVRecovery (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0)
        $parent = [IO.Path]::GetDirectoryName($current)
        if ($parent -eq $current) { break }; $current = $parent
    }
}

function Assert-HyperVExecutionSourceProtectedPath([string]$Path, [string]$PrincipalSid) {
    Assert-HyperVExecutionSourceLocalPath $Path
    $security = Get-Acl -LiteralPath $Path -ErrorAction Stop
    $allowed = @('S-1-5-18', 'S-1-5-32-544', $PrincipalSid)
    $owner = $security.GetOwner([Security.Principal.SecurityIdentifier]).Value
    Assert-HyperVRecovery ($allowed -contains $owner)
    $write = [Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor
        [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor
        [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership
    foreach ($rule in $security.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $write) -ne 0) {
            Assert-HyperVRecovery ($allowed -contains $rule.IdentityReference.Value)
        }
    }
}

function Initialize-HyperVRecoveryMetadata {
    if ('GaiaHyperVRecoveryMetadata' -as [type]) { return }
    # Metadata-only Win32 access; no disk content, mount or executable provider payload.
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class GaiaHyperVRecoveryMetadata {
  [StructLayout(LayoutKind.Sequential)] public struct Info {
    public uint Attributes, CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh;
    public uint Volume, SizeHigh, SizeLow, Links, FileHigh, FileLow;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);
  // Prefix only canonical DOS-local names. Extended syntax must not reinterpret an
  // old Win32 alias, accept another namespace, or change the supported 1024 bound.
  static string NativeLocalPath(string path) {
    if(path==null || path.Length<3 || path.Length>1024 ||
      !((path[0]>='A' && path[0]<='Z') || (path[0]>='a' && path[0]<='z')) || path[1]!=':' || path[2]!='\\')
      throw new InvalidOperationException("Closed local DOS path required");
    if(!System.IO.Path.GetFullPath(path).Equals(path,StringComparison.OrdinalIgnoreCase))
      throw new InvalidOperationException("Canonical local DOS path required");
    string[] parts=path.Substring(3).Split('\\');
    for(int index=0;index<parts.Length;index++) {
      string part=parts[index];
      if(part.Length==0) {
        if(index==parts.Length-1) continue; // Drive root or one directory terminator.
        throw new InvalidOperationException("Empty local DOS component refused");
      }
      if(part.Length>255 || part=="." || part==".." || part.EndsWith(".",StringComparison.Ordinal) || part.EndsWith(" ",StringComparison.Ordinal))
        throw new InvalidOperationException("Local DOS component alias refused");
      foreach(char value in part) if(char.IsControl(value) || "<>:\"/|?*".IndexOf(value)>=0)
        throw new InvalidOperationException("Local DOS component character refused");
      string stem=part.Split('.')[0].TrimEnd(' ').ToUpperInvariant();
      if(stem=="CON" || stem=="PRN" || stem=="AUX" || stem=="NUL" || stem=="CLOCK$" || stem=="CONIN$" || stem=="CONOUT$" ||
        (stem.Length==4 && (stem.StartsWith("COM",StringComparison.Ordinal) || stem.StartsWith("LPT",StringComparison.Ordinal)) &&
        ((stem[3]>='1' && stem[3]<='9') || stem[3]=='\u00b9' || stem[3]=='\u00b2' || stem[3]=='\u00b3')))
        throw new InvalidOperationException("Local DOS device alias refused");
    }
    return @"\\?\"+path;
  }
  static string OrdinaryVolumeRoot(string nativeRoot) {
    string root=nativeRoot.StartsWith(@"\\?\",StringComparison.Ordinal) ? nativeRoot.Substring(4) : nativeRoot;
    string checkedNative=NativeLocalPath(root);
    if(!root.EndsWith("\\",StringComparison.Ordinal) ||
      (!nativeRoot.Equals(root,StringComparison.OrdinalIgnoreCase) && !nativeRoot.Equals(checkedNative,StringComparison.OrdinalIgnoreCase)))
      throw new InvalidOperationException("Original ordinary DOS volume root required");
    return root; // Only remove this helper's DOS namespace marker; no path repair.
  }
  public static SafeFileHandle Open(string path) {
    var handle=CreateFileW(NativeLocalPath(path),0,7,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
    if(handle.IsInvalid) { int error=Marshal.GetLastWin32Error(); handle.Dispose(); throw new Win32Exception(error); } return handle;
  }
  public static SafeFileHandle OpenPayloadRead(string path) {
    // One original readable handle, deny every writer/delete share while it is held.
    var handle=CreateFileW(NativeLocalPath(path),0x80000000,1,IntPtr.Zero,3,0x08200000,IntPtr.Zero);
    if(handle.IsInvalid) { int error=Marshal.GetLastWin32Error(); handle.Dispose(); throw new Win32Exception(error); }
    return handle;
  }
  public static SafeFileHandle OpenFrozenDirectory(string path) {
    // FILE_LIST_DIRECTORY makes the read-only share mask effective for this directory.
    const uint listDirectory = 0x00000001;
    var handle=CreateFileW(NativeLocalPath(path),listDirectory,1,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
    if(handle.IsInvalid) { int error=Marshal.GetLastWin32Error(); handle.Dispose(); throw new Win32Exception(error); }
    return handle;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern bool CreateDirectoryW(string path, IntPtr security);
  public static void CreateDirectoryNew(string path) {
    if(!CreateDirectoryW(NativeLocalPath(path),IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error());
  }
  public static Info Read(SafeFileHandle handle) {
    Info info; if(!GetFileInformationByHandle(handle,out info)) throw new Win32Exception(); return info;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern bool GetVolumePathNameW(string path, System.Text.StringBuilder root, uint capacity);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern bool GetVolumeNameForVolumeMountPointW(string root, System.Text.StringBuilder name, uint capacity);
  public sealed class VolumeBinding { public string Root, Name; }
  // One retained task over ORIGINAL already-held streams; no new process, path reopen,
  // cancellation, retry or FileStream disposal. Parent control replies stay bounded.
  public sealed class PayloadHashBatch {
    public readonly System.IO.FileStream[] Originals; public readonly long[] Sizes;
    public System.Threading.Tasks.Task<string[]> Actual; public Exception Failure; public bool Started;
    public PayloadHashBatch(System.IO.FileStream[] streams,long[] sizes) {
      if(streams==null || sizes==null || streams.Length<1 || streams.Length>256 || streams.Length!=sizes.Length)
        throw new InvalidOperationException("Closed physical hash input required");
      Originals=(System.IO.FileStream[])streams.Clone(); Sizes=(long[])sizes.Clone();
    }
    public void Start() {
      if(Started || Actual!=null) throw new InvalidOperationException("Original physical hash is once-only");
      Started=true; Actual=System.Threading.Tasks.Task.Run(new Func<string[]>(ReadOriginals));
    }
    string[] ReadOriginals() {
      try {
        var result=new string[Originals.Length]; var buffer=new byte[65536]; long total=0;
        for(int index=0;index<Originals.Length;index++) {
          var stream=Originals[index]; long size=Sizes[index], count=0;
          if(stream==null || !stream.CanRead || size<=0 || size>1099511627776L || stream.Length!=size)
            throw new InvalidOperationException("Original physical hash stream differs");
          total=checked(total+size); if(total>1099511627776L) throw new InvalidOperationException("Physical hash total exceeded");
          stream.Position=0;
          using(var hash=System.Security.Cryptography.SHA256.Create()) {
            for(;;) {
              int read=stream.Read(buffer,0,buffer.Length); if(read==0) break;
              count=checked(count+read); if(count>size) throw new InvalidOperationException("Physical hash length exceeded");
              hash.TransformBlock(buffer,0,read,buffer,0);
            }
            if(count!=size || stream.Length!=size) throw new InvalidOperationException("Physical hash EOF differs");
            hash.TransformFinalBlock(new byte[0],0,0);
            result[index]=BitConverter.ToString(hash.Hash).Replace("-","").ToLowerInvariant();
          }
          stream.Position=0;
        }
        return result;
      } catch(Exception error) { if(Failure==null) Failure=error; throw; }
    }
  }
  public static VolumeBinding Volume(string path) {
    var root=new System.Text.StringBuilder(1029); var name=new System.Text.StringBuilder(1025);
    if(!GetVolumePathNameW(NativeLocalPath(path),root,1029)) throw new Win32Exception(Marshal.GetLastWin32Error());
    string ordinaryRoot=OrdinaryVolumeRoot(root.ToString());
    if(!GetVolumeNameForVolumeMountPointW(NativeLocalPath(ordinaryRoot),name,1025)) throw new Win32Exception(Marshal.GetLastWin32Error());
    return new VolumeBinding { Root=ordinaryRoot, Name=name.ToString() };
  }
  [StructLayout(LayoutKind.Sequential)] public struct StorageType { public uint DeviceId; public Guid VendorId; }
  [StructLayout(LayoutKind.Sequential)] public struct DependencyEntry {
    public uint Flags, ProviderFlags; public StorageType Storage; public uint Ancestor;
    public IntPtr Device, HostVolume, DependentVolume, RelativePath;
  }
  [DllImport("virtdisk.dll", ExactSpelling=true)]
  static extern uint GetStorageDependencyInformation(SafeFileHandle handle, uint flags, uint capacity, IntPtr buffer, out uint used);
  public sealed class DependencyRow {
    public uint Flags, ProviderFlags, DeviceId, Ancestor; public Guid VendorId;
    public string Device, HostVolume, DependentVolume, RelativePath;
  }
  // Allocate only AFTER this object has been retained by the original PowerShell owner.
  // Error paths deliberately leave Buffer/Handle/Rows with that owner, never a finally disposal.
  public sealed class DependencyObservation : IDisposable {
    public const int Capacity=1048576;
    public SafeFileHandle Handle; public IntPtr Buffer=IntPtr.Zero; public uint Status, Used;
    public bool Queried, Complete, Disposed;
    public readonly System.Collections.Generic.List<DependencyRow> Rows=new System.Collections.Generic.List<DependencyRow>();
    static void Require(bool value) { if(!value) throw new InvalidOperationException("Closed storage dependency observation refused"); }
    public void Allocate() {
      Require(IntPtr.Size==8 && Environment.Is64BitProcess && Buffer==IntPtr.Zero && !Disposed);
      Require(Marshal.SizeOf(typeof(DependencyEntry))==64);
      Buffer=Marshal.AllocHGlobal(Capacity);
      // Whole buffer initialization also makes the synthetic decoder's undefined bytes explicit.
      Marshal.Copy(new byte[Capacity],0,Buffer,Capacity);
      Marshal.WriteInt32(Buffer,0,2); Marshal.WriteInt32(Buffer,4,0);
    }
    public void Query(SafeFileHandle handle) {
      Require(Buffer!=IntPtr.Zero && !Queried && handle!=null && !handle.IsClosed && !handle.IsInvalid);
      Handle=handle; Queried=true;
      uint used; Status=GetStorageDependencyInformation(handle,0,Capacity,Buffer,out used); Used=used;
      Require(Status==0); Decode(used);
    }
    string Text(IntPtr pointer, ulong entryEnd) {
      if(pointer==IntPtr.Zero) return null;
      long offset=pointer.ToInt64()-Buffer.ToInt64();
      Require(offset>=0 && (ulong)offset>=entryEnd && (offset&1)==0 && offset<Used);
      var value=new System.Text.StringBuilder();
      for(int count=0;count<=1024;count++) {
        Require(offset+2<=Used); short character=Marshal.ReadInt16(Buffer,(int)offset); offset+=2;
        if(character==0) return value.ToString();
        Require(count<1024); value.Append((char)(ushort)character);
      }
      throw new InvalidOperationException("Closed storage dependency string refused");
    }
    // Public only for the no-provider DATA decoder cases in the owning test leaf.
    public void Decode(uint used) {
      Require(IntPtr.Size==8 && Environment.Is64BitProcess && Marshal.SizeOf(typeof(DependencyEntry))==64);
      Require(Buffer!=IntPtr.Zero && !Disposed && !Complete && Rows.Count==0);
      Require(used>=8 && used<=Capacity); Used=used;
      Require(Marshal.ReadInt32(Buffer,0)==2);
      uint count=unchecked((uint)Marshal.ReadInt32(Buffer,4)); Require(count<=1024);
      ulong end=8UL+(ulong)count*64UL; Require(end<=used);
      for(uint index=0;index<count;index++) {
        var entry=(DependencyEntry)Marshal.PtrToStructure(IntPtr.Add(Buffer,checked(8+(int)index*64)),typeof(DependencyEntry));
        var row=new DependencyRow(); Rows.Add(row); // Retain partial managed observation before field conversion.
        row.Flags=entry.Flags; row.ProviderFlags=entry.ProviderFlags; row.DeviceId=entry.Storage.DeviceId;
        row.VendorId=entry.Storage.VendorId; row.Ancestor=entry.Ancestor;
        row.Device=Text(entry.Device,end); row.HostVolume=Text(entry.HostVolume,end);
        row.DependentVolume=Text(entry.DependentVolume,end); row.RelativePath=Text(entry.RelativePath,end);
      }
      Complete=true;
    }
    public void Dispose() {
      if(Buffer!=IntPtr.Zero) { Marshal.FreeHGlobal(Buffer); Buffer=IntPtr.Zero; } Disposed=true;
      // Handle is owned by the original Owner.Handles collection, not by this temporary buffer.
    }
  }
}
'@ -ErrorAction Stop | Out-Null
}

function Get-HyperVRecoveryMetadata($Owner, [string]$Path) {
    Assert-HyperVExecutionSourceLocalPath $Path
    Assert-HyperVRecovery ($Owner.Handles.Count -lt 16384)
    $handle = [GaiaHyperVRecoveryMetadata]::Open($Path)
    $Owner.PendingHandle = $handle # Actual native object before collection bookkeeping.
    $Owner.Handles.Add($handle); $Owner.PendingHandle = $null
    $info = [GaiaHyperVRecoveryMetadata]::Read($handle)
    Assert-HyperVRecovery (($info.Attributes -band 0x410) -eq 0 -and $info.Links -eq 1)
    return [pscustomobject]@{ Handle = $handle; Path = $Path; Volume = $info.Volume.ToString('x8');
        FileId = $info.FileHigh.ToString('x8') + $info.FileLow.ToString('x8');
        Created = $info.CreationHigh.ToString('x8') + $info.CreationLow.ToString('x8');
        Write = $info.WriteHigh.ToString('x8') + $info.WriteLow.ToString('x8');
        Size = ([uint64]$info.SizeHigh * 4294967296 + $info.SizeLow).ToString() }
}

function Assert-HyperVRecoveryMetadata($Owner, $Original, [switch]$Frozen) {
    $named = Get-HyperVRecoveryMetadata $Owner $Original.Path
    $held = [GaiaHyperVRecoveryMetadata]::Read($Original.Handle)
    Assert-HyperVRecovery ($held.Links -eq 1 -and ($held.Attributes -band 0x410) -eq 0)
    Assert-HyperVRecovery ($named.Volume -ceq $Original.Volume -and $named.FileId -ceq $Original.FileId -and $named.Created -ceq $Original.Created)
    Assert-HyperVRecovery ($held.Volume.ToString('x8') -ceq $Original.Volume)
    Assert-HyperVRecovery (($held.FileHigh.ToString('x8') + $held.FileLow.ToString('x8')) -ceq $Original.FileId)
    if ($Frozen) { Assert-HyperVRecovery ($named.Write -ceq $Original.Write -and $named.Size -ceq $Original.Size) }
    Close-HyperVRecoveryMetadataObservation $Owner $named
}

function Close-HyperVRecoveryMetadataObservation($Owner, $Observation) {
    Assert-HyperVRecovery ($Owner.Handles.Contains($Observation.Handle))
    $Observation.Handle.Dispose(); [void]$Owner.Handles.Remove($Observation.Handle)
}

function Assert-HyperVRecoveryNoReplication($Vm) {
    # Query the documented complete enabled set; a per-VM not-enabled exception is NOT absence.
    $relationships = @(Get-VMReplication -ErrorAction Stop | Select-Object -First 257)
    Assert-HyperVRecovery ($relationships.Count -le 256)
    foreach ($relationship in $relationships) {
        Assert-HyperVRecoveryProperties $relationship @('VMId')
        Assert-HyperVRecovery ([Guid]::Parse($relationship.VMId.ToString()) -ne $Vm.Id)
    }
}

function Assert-HyperVRecoveryManagement($Topology) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    Assert-HyperVRecovery ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))
    Assert-HyperVRecovery ($identity.User.Value -ceq $Topology.principalSid)
    $owners = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    [void]$owners.Add('S-1-5-18')
    foreach ($sid in @('S-1-5-32-544', 'S-1-5-32-578')) {
        foreach ($member in @(Get-LocalGroupMember -SID ([Security.Principal.SecurityIdentifier]::new($sid)) -ErrorAction Stop)) {
            # Nested/domain groups require a separately implemented expansion/authority owner.
            Assert-HyperVRecoveryProperties $member @('ObjectClass', 'SID')
            Assert-HyperVRecovery ($member.ObjectClass -ceq 'User')
            [void]$owners.Add($member.SID.Value)
        }
    }
    Assert-HyperVRecovery ($owners.SetEquals([string[]]$Topology.managementOwners))
}

function Assert-HyperVRecoveryTemplateRows($Rows,[string[]]$Fields,[int]$Maximum) {
    Assert-HyperVRecovery ($Rows -is [array] -and $Rows.Count -gt 0 -and $Rows.Count -le $Maximum)
    foreach($row in $Rows){Assert-HyperVRecoveryFields $row $Fields}
}

function Assert-HyperVRecoveryTemplateShape($Value) {
    Assert-HyperVRecoveryFields $Value @('version','hostUuid','principalSid','selectionSha256','originalSha256',
        'sources','resources','protectedResources','writers','managementOwners','modules','capture')
    Assert-HyperVRecovery ($Value.version -is [int] -and $Value.version -eq 2)
    Assert-HyperVRecoveryUuid $Value.hostUuid;Assert-HyperVRecoveryDigest $Value.selectionSha256;Assert-HyperVRecoveryDigest $Value.originalSha256
    Assert-HyperVRecovery ($Value.principalSid -is [string] -and $Value.principalSid.Length -gt 0)
    Assert-HyperVRecoveryTemplateRows $Value.sources @('id','configurationId','creationTime','disks','nics') 8
    foreach($source in $Value.sources){
        Assert-HyperVRecoveryTemplateRows $source.disks @('path','volume','fileId','created','diskIdentifier','controllerType','controllerNumber','controllerLocation') 16
        Assert-HyperVRecovery ($source.nics -is [array] -and $source.nics.Count -le 16)
        foreach($nic in $source.nics){Assert-HyperVRecoveryFields $nic @('id','macAddress')}
    }
    Assert-HyperVRecoveryTemplateRows $Value.resources @('reference','physicalIdentity','incarnation','component','vmId','diskFileIds') 5
    Assert-HyperVRecoveryTemplateRows $Value.protectedResources @('reference','physicalIdentity','incarnation','kind','role','component',
        'vmId','configurationId','creationTime','path','volume','fileId','created','diskIdentifier') 64
    Assert-HyperVRecoveryTemplateRows $Value.writers @('domain','bindings') 8
    foreach($writer in $Value.writers){Assert-HyperVRecoveryTemplateRows $writer.bindings @('reference','vmId') 256}
    Assert-HyperVRecoveryTemplateRows $Value.modules @('name','sha256','guid','version') 4
    Assert-HyperVRecovery ($Value.managementOwners -is [array] -and $Value.managementOwners.Count -gt 0 -and $Value.managementOwners.Count -le 256)
    foreach($sid in $Value.managementOwners){Assert-HyperVRecovery ($sid -is [string])}
    Assert-HyperVRecoveryFields $Value.capture @('exportReference','exportParent','readerScriptSha256')
    Assert-HyperVRecovery ($Value.capture.exportReference -is [string] -and $Value.capture.exportReference.Length -gt 0 -and
        $Value.capture.exportParent -is [string] -and $Value.capture.exportParent.Length -gt 0)
    Assert-HyperVRecoveryDigest $Value.capture.readerScriptSha256
}

function Get-HyperVRecoveryTopologyTemplateSha256([byte[]]$Bytes) {
    Assert-HyperVRecovery ($Bytes.Length -gt 0 -and $Bytes.Length -le 262144 -and
        -not ($Bytes.Length -ge 3 -and $Bytes[0] -eq 239 -and $Bytes[1] -eq 187 -and $Bytes[2] -eq 191))
    $encoding=[Text.UTF8Encoding]::new($false,$true);$text=$encoding.GetString($Bytes)
    $value=$text|ConvertFrom-Json -ErrorAction Stop;if($value.version -eq 3){Assert-HyperVExecutionCaptureTopology $value}else{Assert-HyperVRecoveryTemplateShape $value}
    $containers=[Collections.Generic.List[object]]::new();$selected=-1
    for($at=0;$at -lt $text.Length;$at++){
        $character=$text[$at]
        if($character -eq '{' -or $character -eq '['){
            $containers.Add([pscustomobject]@{Object=($character -eq '{');Keys=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)})
            continue
        }
        if($character -eq '}' -or $character -eq ']'){$containers.RemoveAt($containers.Count-1);continue}
        if($character -ne '"'){continue}
        $start=$at;$at++
        while($at -lt $text.Length -and $text[$at] -ne '"'){if($text[$at] -eq '\'){$at++};$at++}
        Assert-HyperVRecovery ($at -lt $text.Length)
        $token=$text.Substring($start,$at-$start+1);$next=$at+1
        while($next -lt $text.Length -and [regex]::IsMatch($text[$next].ToString(),'[ \t\r\n]')){$next++}
        if($next -ge $text.Length -or $text[$next] -ne ':'){continue}
        Assert-HyperVRecovery ($containers.Count -gt 0)
        $container=$containers[$containers.Count-1];$key=$token|ConvertFrom-Json -ErrorAction Stop
        Assert-HyperVRecovery ($container.Object -and $key -is [string] -and $container.Keys.Add($key))
        if(-not $key.Equals('selectionSha256',[StringComparison]::OrdinalIgnoreCase)){continue}
        Assert-HyperVRecovery ($containers.Count -eq 1 -and $token -ceq '"selectionSha256"' -and $selected -lt 0)
        $next++;while($next -lt $text.Length -and [regex]::IsMatch($text[$next].ToString(),'[ \t\r\n]')){$next++}
        Assert-HyperVRecovery ($next -lt $text.Length -and [regex]::IsMatch($text.Substring($next),'^"[a-f0-9]{64}"'))
        $selected=$next+1
    }
    Assert-HyperVRecovery ($selected -ge 0 -and $containers.Count -eq 0)
    $offset=$encoding.GetByteCount($text.Substring(0,$selected));$normalized=[byte[]]$Bytes.Clone()
    Assert-HyperVRecovery ($offset+64 -le $normalized.Length)
    for($index=$offset;$index -lt $offset+64;$index++){$normalized[$index]=48}
    $domain=[Text.Encoding]::ASCII.GetBytes('GAIA-HYPERV-TOPOLOGY-TEMPLATE-V1'+[char]0)
    $combined=[byte[]]::new($domain.Length+$normalized.Length);[Array]::Copy($domain,0,$combined,0,$domain.Length)
    [Array]::Copy($normalized,0,$combined,$domain.Length,$normalized.Length)
    return Get-HyperVRecoverySha $combined
}

function Read-HyperVRecoveryTopology($Owner) {
    $path = Join-Path $script:HyperVRecoveryRoot 'hyperv-topology.json'
    Assert-HyperVExecutionSourceProtectedPath $script:HyperVRecoveryRoot $Owner.PrincipalSid
    Assert-HyperVExecutionSourceProtectedPath (Join-Path $script:HyperVRecoveryRoot 'claims') $Owner.PrincipalSid
    Assert-HyperVExecutionSourceProtectedPath $path $Owner.PrincipalSid
    $stream = [IO.File]::Open($path, 'Open', 'Read', 'Read')
    $Owner.TopologyFile = $stream
    $Owner.TopologyMetadata = Get-HyperVRecoveryMetadata $Owner $path
    Assert-HyperVRecovery ($stream.Length -gt 0 -and $stream.Length -le 262144)
    $bytes = [byte[]]::new([int]$stream.Length); $read = 0
    while ($read -lt $bytes.Length) { $count = $stream.Read($bytes, $read, $bytes.Length - $read); Assert-HyperVRecovery ($count -gt 0); $read += $count }
    $Owner.TopologySha256 = Get-HyperVRecoverySha $bytes
    $value = [Text.UTF8Encoding]::new($false, $true).GetString($bytes) | ConvertFrom-Json -ErrorAction Stop
    $fields = @('version', 'hostUuid', 'principalSid', 'selectionSha256', 'originalSha256', 'sources', 'resources', 'protectedResources', 'writers', 'managementOwners', 'modules')
    if ($value.version -eq 2) { $fields += 'capture' }
    if($value.version -eq 3){$fields += @('profile','operationId','sourceIdentitySha256','capture')}
    Assert-HyperVRecoveryFields $value $fields
    Assert-HyperVRecovery ($value.version -is [int] -and @([int]1,[int]2,[int]3) -contains $value.version)
    if($value.version -eq 3){Assert-HyperVExecutionCaptureTopology $value}
    if($null -ne $script:HyperVRecoveryEntry){Assert-HyperVRecovery (($script:HyperVExecutionCapture -and $value.version -eq 3) -or (-not $script:HyperVExecutionCapture -and $value.version -ne 3))}
    if ($value.version -eq 2 -or $value.version -eq 3) {
        $Owner.TopologyTemplateSha256=Get-HyperVRecoveryTopologyTemplateSha256 $bytes
        Assert-HyperVRecoveryCaptureTopology $value.capture $Owner.PrincipalSid
    }
    Assert-HyperVRecoveryUuid $value.hostUuid
    Assert-HyperVRecoveryDigest $value.selectionSha256; Assert-HyperVRecoveryDigest $value.originalSha256
    Assert-HyperVRecovery ($value.principalSid -ceq $Owner.PrincipalSid)
    return $value
}

function Initialize-HyperVRecoveryModules($Owner) {
    $fixed = @(
        @('Hyper-V', 'C:\Windows\System32\WindowsPowerShell\v1.0\Modules\Hyper-V\Hyper-V.psd1'),
        @('Storage', 'C:\Windows\System32\WindowsPowerShell\v1.0\Modules\Storage\Storage.psd1'),
        @('CimCmdlets', 'C:\Windows\System32\WindowsPowerShell\v1.0\Modules\CimCmdlets\CimCmdlets.psd1'),
        @('Microsoft.PowerShell.LocalAccounts', 'C:\Windows\System32\WindowsPowerShell\v1.0\Modules\Microsoft.PowerShell.LocalAccounts\Microsoft.PowerShell.LocalAccounts.psd1')
    )
    Assert-HyperVRecovery ($Owner.Topology.modules -is [array] -and $Owner.Topology.modules.Count -eq $fixed.Count)
    foreach ($spec in $fixed) {
        $rows = @($Owner.Topology.modules | Where-Object { $_.name -ceq $spec[0] })
        Assert-HyperVRecovery ($rows.Count -eq 1)
        Assert-HyperVRecoveryFields $rows[0] @('name', 'sha256', 'guid', 'version')
        Assert-HyperVRecoveryDigest $rows[0].sha256
        $stream = [IO.File]::Open($spec[1], 'Open', 'Read', 'Read'); $Owner.PendingRecord = $stream
        $held = [pscustomobject]@{ Name = $spec[0]; Path = $spec[1]; Stream = $stream; Metadata = $null; Expected = $rows[0]; Actual = $null }
        $Owner.Modules.Add($held); $Owner.PendingRecord = $null
        $held.Metadata = Get-HyperVRecoveryMetadata $Owner $held.Path
        Assert-HyperVRecovery ((Get-HyperVRecoverySha (Read-HyperVRecoveryHeldBytes $stream 1048576)) -ceq $held.Expected.sha256)
        # Absolute trusted system paths, never PSModulePath/user/request-selected modules.
        Import-Module -Name $held.Path -Force -ErrorAction Stop | Out-Null
        $actual = @(Get-Module -Name $held.Name -ErrorAction Stop)
        Assert-HyperVRecovery ($actual.Count -eq 1)
        $held.Actual = $actual[0]
        Assert-HyperVRecovery ($held.Actual.ModuleBase.Equals([IO.Path]::GetDirectoryName($held.Path), [StringComparison]::OrdinalIgnoreCase))
        Assert-HyperVRecovery ($held.Actual.Guid.ToString('D').ToLowerInvariant() -ceq $held.Expected.guid -and $held.Actual.Version.ToString() -ceq $held.Expected.version)
    }
}

function Assert-HyperVRecoveryModules($Owner) {
    Assert-HyperVRecovery ($Owner.Modules.Count -eq 4)
    foreach ($held in $Owner.Modules) {
        Assert-HyperVRecoveryMetadata $Owner $held.Metadata -Frozen
        Assert-HyperVRecovery ((Get-HyperVRecoverySha (Read-HyperVRecoveryHeldBytes $held.Stream 1048576)) -ceq $held.Expected.sha256)
        $actual = @(Get-Module -Name $held.Name -ErrorAction Stop)
        Assert-HyperVRecovery ($actual.Count -eq 1 -and [object]::ReferenceEquals($actual[0], $held.Actual))
    }
}

function Assert-HyperVRecoveryTopologyInventory($Owner) {
    if($Owner.Topology.version -eq 3){Assert-HyperVExecutionCaptureTopology $Owner.Topology;return}
    $topology = $Owner.Topology
    Assert-HyperVRecovery ($topology.sources -is [array] -and $topology.sources.Count -ge 1 -and $topology.sources.Count -le 8)
    $ids = @($topology.sources | ForEach-Object { $_.id })
    Assert-HyperVRecovery (@($ids | Select-Object -Unique).Count -eq $ids.Count)
    Assert-HyperVRecovery ($topology.protectedResources -is [array] -and $topology.protectedResources.Count -ge 8 -and $topology.protectedResources.Count -le 64)
    foreach ($kind in @('control-plane', 'catalog', 'key-custody')) {
        Assert-HyperVRecovery (@($topology.protectedResources | Where-Object { $_.kind -ceq $kind -and $_.role -ceq 'external' }).Count -ge 1)
    }
    $components = @('machine-data', 'application-database', 'redis-data', 'backend-config', 'blob-data')
    Assert-HyperVRecovery ($topology.resources -is [array] -and $topology.resources.Count -eq 5)
    foreach ($component in $components) {
        $rows = @($topology.resources | Where-Object { $_.component -ceq $component })
        Assert-HyperVRecovery ($rows.Count -eq 1)
        Assert-HyperVRecoveryFields $rows[0] @('reference', 'physicalIdentity', 'incarnation', 'component', 'vmId', 'diskFileIds')
        Assert-HyperVRecovery ($ids -ccontains $rows[0].vmId -and @($rows[0].diskFileIds).Count -gt 0)
        Assert-HyperVRecovery (@($topology.protectedResources | Where-Object { $_.component -ceq $component -and $_.role -ceq 'target' }).Count -eq 1)
    }
    $domains = @('api', 'workers', 'postgres', 'redis', 'blobs', 'configuration', 'machines', 'privileged-control')
    Assert-HyperVRecovery ($topology.writers -is [array] -and $topology.writers.Count -eq 8)
    for ($index = 0; $index -lt 8; $index++) {
        $row = $topology.writers[$index]; Assert-HyperVRecoveryFields $row @('domain', 'bindings')
        Assert-HyperVRecovery ($row.domain -ceq $domains[$index] -and @($row.bindings).Count -ge 1 -and @($row.bindings).Count -le 256)
        foreach ($writer in $row.bindings) {
            Assert-HyperVRecoveryFields $writer @('reference', 'vmId')
            $hostOwner = $writer.vmId -ceq ('host:' + $topology.principalSid)
            Assert-HyperVRecovery (($ids -ccontains $writer.vmId) -or ($index -eq 7 -and $hostOwner))
        }
    }
}

function Open-HyperVRecoverySource($Owner, $Expected) {
    Assert-HyperVRecoveryFields $Expected @('id', 'configurationId', 'creationTime', 'disks', 'nics')
    Assert-HyperVRecoveryUuid $Expected.id
    $vm = Get-VM -Id ([Guid]$Expected.id) -ErrorAction Stop
    $Owner.PendingVm = $vm
    Assert-HyperVRecoveryProperties $vm @('Id', 'IsClustered', 'State', 'AutomaticStartAction')
    Assert-HyperVRecovery ($null -ne $vm -and -not $vm.IsClustered)
    $settings = Get-HyperVRecoveryCurrentSettings $vm
    $Owner.PendingSettings = $settings
    Assert-HyperVRecovery ($settings.ConfigurationID -ceq $Expected.configurationId -and $settings.CreationTime.ToUniversalTime().ToString('o') -ceq $Expected.creationTime)
    Assert-HyperVRecovery (@(Get-VMSnapshot -VM $vm -ErrorAction Stop).Count -eq 0)
    Assert-HyperVRecoveryNoReplication $vm
    $source = [pscustomobject]@{ Object = $vm; Settings = $settings; Expected = $Expected; Disks = [Collections.Generic.List[object]]::new(); Drives = @(); Nics = @() }
    $Owner.Sources.Add($source) # Actual VM/settings before disk observers/bookkeeping.
    $Owner.PendingVm = $null; $Owner.PendingSettings = $null
    $drives = @(Get-VMHardDiskDrive -VM $vm -ErrorAction Stop)
    $source.Drives = $drives
    Assert-HyperVRecovery ($drives.Count -ge 1 -and $drives.Count -le 16 -and $drives.Count -eq @($Expected.disks).Count)
    foreach ($drive in $drives) { Open-HyperVRecoveryDisk $Owner $source $drive }
    $source.Nics = @(Get-VMNetworkAdapter -VM $vm -ErrorAction Stop)
    Assert-HyperVRecovery ($source.Nics.Count -le 16 -and $source.Nics.Count -eq @($Expected.nics).Count)
    foreach ($nic in $source.Nics) { Assert-HyperVRecoveryNic $nic $Expected.nics }
}

function Assert-HyperVRecoveryNic($Nic, $Expected) {
    Assert-HyperVRecoveryProperties $Nic @('Id', 'MacAddress', 'SwitchId', 'SwitchName')
    $rows = @($Expected | Where-Object { $_.id -ceq $Nic.Id })
    Assert-HyperVRecovery ($rows.Count -eq 1)
    Assert-HyperVRecoveryFields $rows[0] @('id', 'macAddress')
    Assert-HyperVRecovery ($rows[0].macAddress -ceq $Nic.MacAddress)
}

function Open-HyperVRecoveryDisk($Owner, $Source, $Drive) {
    $Owner.PendingDrive = $Drive
    Assert-HyperVRecoveryProperties $Drive @('Path', 'ControllerType', 'ControllerNumber', 'ControllerLocation')
    Assert-HyperVRecovery (-not [string]::IsNullOrEmpty($Drive.Path))
    $expected = @($Source.Expected.disks | Where-Object { $_.path -ceq $Drive.Path })
    Assert-HyperVRecovery ($expected.Count -eq 1)
    $row = $expected[0]
    Assert-HyperVRecoveryFields $row @('path', 'volume', 'fileId', 'created', 'diskIdentifier', 'controllerType', 'controllerNumber', 'controllerLocation')
    $vhd = Get-VHD -Path $Drive.Path -ErrorAction Stop
    $Owner.PendingVhd = $vhd
    Assert-HyperVRecovery ($vhd.VhdFormat.ToString() -ceq 'VHDX' -and @('Fixed', 'Dynamic') -ccontains $vhd.VhdType.ToString())
    Assert-HyperVRecovery ([string]::IsNullOrEmpty($vhd.ParentPath))
    $metadata = Get-HyperVRecoveryMetadata $Owner $Drive.Path
    $storage = Get-HyperVRecoveryDiskAttachment $Owner $Drive.Path $metadata
    $Source.Disks.Add([pscustomobject]@{ Drive = $Drive; Vhd = $vhd; Metadata = $metadata; Expected = $row; Storage = $storage })
    $Owner.PendingStorage = $null
    $Owner.PendingDrive = $null; $Owner.PendingVhd = $null
    Assert-HyperVRecovery ($metadata.Volume -ceq $row.volume -and $metadata.FileId -ceq $row.fileId -and $metadata.Created -ceq $row.created)
    Assert-HyperVRecovery ([Guid]::Parse($vhd.DiskIdentifier.ToString()).ToString('D').ToLowerInvariant() -ceq $row.diskIdentifier)
    foreach ($field in @('ControllerType', 'ControllerNumber', 'ControllerLocation')) { Assert-HyperVRecovery ($Drive.$field.ToString() -ceq $row.($field.Substring(0,1).ToLowerInvariant() + $field.Substring(1)).ToString()) }
}

function Assert-HyperVRecoveryImage($Image, [string]$Path, $Metadata) {
    Assert-HyperVRecoveryProperties $Image @('ImagePath', 'StorageType', 'DevicePath', 'FileSize', 'Size', 'LogicalSectorSize', 'BlockSize', 'Attached', 'Number')
    Assert-HyperVRecovery ($Image.ImagePath -is [string] -and $Image.ImagePath.Equals($Path, [StringComparison]::OrdinalIgnoreCase))
    Assert-HyperVRecovery ($Image.StorageType -is [uint32] -and $Image.StorageType -eq 3)
    Assert-HyperVRecovery ($Image.Attached -is [bool] -and $Image.Number -is [uint32])
    Assert-HyperVRecovery ($null -eq $Image.DevicePath -or ($Image.DevicePath -is [string] -and $Image.DevicePath.Length -le 1024))
    Assert-HyperVRecovery ([string]::IsNullOrEmpty($Image.DevicePath)) # Positive host-device exposure is always refused.
    foreach ($field in @('FileSize', 'Size', 'LogicalSectorSize', 'BlockSize')) { Assert-HyperVRecovery ($Image.$field -is [uint64]) }
    Assert-HyperVRecovery ($Image.FileSize -gt 0 -and $Image.Size -gt 0 -and $Image.FileSize.ToString() -ceq $Metadata.Size)
    Assert-HyperVRecovery (@([uint64]512, [uint64]4096) -contains $Image.LogicalSectorSize)
    Assert-HyperVRecovery ($Image.BlockSize -le $Image.Size)
}

function Get-HyperVRecoveryRelativePath([string]$Path) {
    Assert-HyperVRecovery (-not [string]::IsNullOrEmpty($Path) -and $Path.Length -le 1024 -and -not $Path.Contains('/') -and -not $Path.Contains(':'))
    # The documented relative path can have a single root separator; never accept UNC/traversal.
    Assert-HyperVRecovery (-not $Path.StartsWith('\\'))
    $relative = $Path.TrimStart([char]'\')
    foreach ($part in $relative.Split([char]'\')) { Assert-HyperVRecovery ($part.Length -gt 0 -and $part -cne '.' -and $part -cne '..') }
    return $relative
}

function Assert-HyperVRecoveryDependencyRows($Observation, $Storage, $Image, $Owner, $Metadata) {
    Assert-HyperVRecovery ($Observation.Complete -and $Observation.Status -eq 0 -and $Observation.Rows.Count -le 1024)
    $matchingDependencies = [Collections.Generic.List[object]]::new()
    foreach ($row in $Observation.Rows) {
        Assert-HyperVRecovery ($row.HostVolume -is [string] -and $row.HostVolume -cmatch '^\\\\\?\\Volume\{[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}\}\\$')
        $relative = Get-HyperVRecoveryRelativePath $row.RelativePath
        foreach ($value in @($row.Device, $row.DependentVolume)) { Assert-HyperVRecovery ($null -eq $value -or ($value -is [string] -and $value.Length -le 1024)) }
        Assert-HyperVRecovery ($row.HostVolume.Equals($Storage.Volume.Name, [StringComparison]::OrdinalIgnoreCase))
        $backing = Get-HyperVRecoveryMetadata $Owner ($Storage.Volume.Root + $relative)
        $same = $backing.Volume -ceq $Metadata.Volume -and $backing.FileId -ceq $Metadata.FileId
        $sameName = $relative.Equals($Storage.Relative, [StringComparison]::OrdinalIgnoreCase)
        if ($same -or $sameName) {
            Assert-HyperVRecovery ($same -and $sameName -and $backing.Created -ceq $Metadata.Created)
            $matchingDependencies.Add($row)
        }
        Close-HyperVRecoveryMetadataObservation $Owner $backing
    }
    Assert-HyperVRecovery ($matchingDependencies.Count -le 1)
    foreach ($row in $matchingDependencies) {
        Assert-HyperVRecovery ($row.DeviceId -eq 3 -and $row.VendorId -eq [Guid]'ec984aec-a0f9-47e9-901f-71415a66345b')
        Assert-HyperVRecovery ($row.ProviderFlags -eq 0 -and $row.Ancestor -eq 0 -and ([uint64]$row.Flags -band [uint64]4294965593) -eq 0)
        # Documented NO_HOST_DISK, not a generic Attached Boolean, distinguishes guest-only use.
        Assert-HyperVRecovery (($row.Flags -band 0x200) -ne 0 -and [string]::IsNullOrEmpty($row.Device))
        Assert-HyperVRecovery ([string]::IsNullOrEmpty($row.DependentVolume))
    }
    if ($matchingDependencies.Count -eq 0) { Assert-HyperVRecovery (-not $Image.Attached) }
}

function New-HyperVRecoveryDependencyObservation { return [GaiaHyperVRecoveryMetadata+DependencyObservation]::new() }

function Read-HyperVRecoveryDependencyObservation($Observation, $Handle) { $Observation.Allocate(); $Observation.Query($Handle) }

function Get-HyperVRecoveryVolume([string]$Path) { return [GaiaHyperVRecoveryMetadata]::Volume($Path) }

function Open-HyperVRecoveryVolumeRoot([string]$Path) { return [GaiaHyperVRecoveryMetadata]::Open($Path) }

function Read-HyperVRecoveryVolumeRoot($Handle) { return [GaiaHyperVRecoveryMetadata]::Read($Handle) }

function Get-HyperVRecoveryDiskAttachment($Owner, [string]$Path, $Metadata, $OriginalStorage = $null) {
    $storage = $OriginalStorage
    if ($null -eq $storage) {
        $storage = [pscustomobject]@{ Volume = $null; Handle = $null; Info = $null; Relative = $null; Images = $null;
            CurrentImages = $null; InitialDependency = $null; CurrentDependency = $null }
    }
    $Owner.PendingStorage = $storage
    $images = [Collections.Generic.List[object]]::new(); $Owner.PendingImages = $images
    Get-DiskImage -ImagePath $Path -ErrorAction Stop | ForEach-Object {
        $Owner.PendingImage = $_; $images.Add($_); $Owner.PendingImage = $null
        Assert-HyperVRecovery ($images.Count -le 2)
    }
    Assert-HyperVRecovery ($images.Count -eq 1); Assert-HyperVRecoveryImage $images[0] $Path $Metadata
    $storage.CurrentImages = $images; if ($null -eq $storage.Images) { $storage.Images = $images }
    $volume = Get-HyperVRecoveryVolume $Path
    Assert-HyperVRecovery ($volume.Root -cmatch '^[A-Za-z]:\\' -and $volume.Root.EndsWith('\') -and $volume.Root.Length -le 1024)
    Assert-HyperVRecovery ($volume.Name -cmatch '^\\\\\?\\Volume\{[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}\}\\$')
    Assert-HyperVRecovery ($Path.StartsWith($volume.Root, [StringComparison]::OrdinalIgnoreCase))
    if ($null -eq $OriginalStorage) {
        $storage.Volume = $volume; $storage.Relative = Get-HyperVRecoveryRelativePath ($Path.Substring($volume.Root.Length))
        $storage.Handle = Open-HyperVRecoveryVolumeRoot $volume.Root
        $Owner.PendingHandle = $storage.Handle; $Owner.Handles.Add($storage.Handle); $Owner.PendingHandle = $null
        $storage.Info = Read-HyperVRecoveryVolumeRoot $storage.Handle
    } else {
        Assert-HyperVRecovery ($volume.Root.Equals($storage.Volume.Root, [StringComparison]::OrdinalIgnoreCase) -and $volume.Name.Equals($storage.Volume.Name, [StringComparison]::OrdinalIgnoreCase))
    }
    $held = Read-HyperVRecoveryVolumeRoot $storage.Handle
    Assert-HyperVRecovery (($held.Attributes -band 0x410) -eq 0x10 -and $held.Volume.ToString('x8') -ceq $Metadata.Volume)
    foreach ($field in @('Volume', 'FileHigh', 'FileLow', 'CreationHigh', 'CreationLow')) { Assert-HyperVRecovery ($held.$field -eq $storage.Info.$field) }
    # Re-open only a metadata observation of the named root, never replace the original owner.
    $named = Open-HyperVRecoveryVolumeRoot $volume.Root; $Owner.PendingHandle = $named; $Owner.Handles.Add($named); $Owner.PendingHandle = $null
    $namedInfo = Read-HyperVRecoveryVolumeRoot $named
    foreach ($field in @('Volume', 'FileHigh', 'FileLow', 'CreationHigh', 'CreationLow')) { Assert-HyperVRecovery ($held.$field -eq $namedInfo.$field) }
    Assert-HyperVRecovery (($namedInfo.Attributes -band 0x410) -eq 0x10)
    $observation = New-HyperVRecoveryDependencyObservation; $Owner.PendingStorageObservation = $observation
    $storage.CurrentDependency = $observation
    if ($null -eq $storage.InitialDependency) { $storage.InitialDependency = $observation }
    Read-HyperVRecoveryDependencyObservation $observation $storage.Handle
    Assert-HyperVRecoveryDependencyRows $observation $storage $images[0] $Owner $Metadata
    # The legacy projection can veto positive host exposure; empty is never sufficient evidence.
    Assert-HyperVRecovery (@($images | Get-Disk -ErrorAction Stop).Count -eq 0)
    Assert-HyperVRecoveryMetadata $Owner $Metadata
    $observation.Dispose(); $Owner.PendingStorageObservation = $null
    $named.Dispose(); [void]$Owner.Handles.Remove($named)
    $Owner.PendingImages = $null
    return $storage
}

function Assert-HyperVRecoveryAttachmentGraph($Owner) {
    $vms = @(Get-VM -ErrorAction Stop | Select-Object -First 257)
    Assert-HyperVRecovery ($vms.Count -le 256)
    $selected = @($Owner.Sources | ForEach-Object { $_.Object.Id.ToString('D').ToLowerInvariant() })
    $count = 0
    foreach ($vm in $vms) {
        foreach ($drive in @(Get-VMHardDiskDrive -VM $vm -ErrorAction Stop | Select-Object -First 1025)) {
            Assert-HyperVRecovery (++$count -le 1024)
            if ([string]::IsNullOrEmpty($drive.Path)) { throw 'Unsupported Hyper-V host storage attachment' }
            $metadata = Get-HyperVRecoveryMetadata $Owner $drive.Path
            $vhd = Get-VHD -Path $drive.Path -ErrorAction Stop
            foreach ($source in $Owner.Sources) { foreach ($disk in $source.Disks) {
                $sameFile = $metadata.Volume -ceq $disk.Metadata.Volume -and $metadata.FileId -ceq $disk.Metadata.FileId
                $sameDiskId = $vhd.DiskIdentifier.ToString() -ceq $disk.Vhd.DiskIdentifier.ToString()
                if ($sameFile -or $sameDiskId) {
                    Assert-HyperVRecovery ($vm.Id -eq $source.Object.Id -and $drive.Path -ceq $disk.Drive.Path)
                }
            } }
            Close-HyperVRecoveryMetadataObservation $Owner $metadata
        }
    }
    foreach ($id in $selected) { Assert-HyperVRecovery (@($vms | Where-Object { $_.Id.ToString('D').ToLowerInvariant() -ceq $id }).Count -eq 1) }
}

function Get-HyperVRecoveryOriginalSha($Owner) {
    $rows = @($Owner.Sources | ForEach-Object {
        [ordered]@{ id = $_.Expected.id; configurationId = $_.Expected.configurationId; creationTime = $_.Expected.creationTime;
            disks = @($_.Disks | ForEach-Object { [ordered]@{ volume = $_.Metadata.Volume; fileId = $_.Metadata.FileId;
                created = $_.Metadata.Created; diskIdentifier = $_.Expected.diskIdentifier; path = $_.Drive.Path;
                controllerType = $_.Drive.ControllerType.ToString(); controllerNumber = $_.Drive.ControllerNumber; controllerLocation = $_.Drive.ControllerLocation } });
            nics = @($_.Nics | ForEach-Object { [ordered]@{ id = $_.Id; macAddress = $_.MacAddress } }) }
    })
    return Get-HyperVRecoverySha (ConvertTo-HyperVRecoveryBytes $rows)
}

function Assert-HyperVRecoveryResources($Owner) {
    foreach ($resource in $Owner.Topology.resources) {
        $source = @($Owner.Sources | Where-Object { $_.Expected.id -ceq $resource.vmId })
        Assert-HyperVRecovery ($source.Count -eq 1)
        foreach ($id in $resource.diskFileIds) { Assert-HyperVRecovery (@($source[0].Disks | Where-Object { $_.Metadata.FileId -ceq $id }).Count -eq 1) }
    }
}

function Open-HyperVRecoveryProtectedResources($Owner) {
    $sourceIds = @($Owner.Sources | ForEach-Object { $_.Expected.id })
    $sourceFiles = @($Owner.Sources | ForEach-Object { $_.Disks } | ForEach-Object { $_.Metadata.Volume + ':' + $_.Metadata.FileId })
    $targetFiles = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($expected in $Owner.Topology.protectedResources) {
        Assert-HyperVRecoveryFields $expected @('reference', 'physicalIdentity', 'incarnation', 'kind', 'role', 'component',
            'vmId', 'configurationId', 'creationTime', 'path', 'volume', 'fileId', 'created', 'diskIdentifier')
        Assert-HyperVRecoveryUuid $expected.vmId
        Assert-HyperVRecovery ($sourceIds -cnotcontains $expected.vmId)
        Assert-HyperVRecovery ($sourceFiles -cnotcontains ($expected.volume + ':' + $expected.fileId))
        $vm = Get-VM -Id ([Guid]$expected.vmId) -ErrorAction Stop; $Owner.PendingVm = $vm
        Assert-HyperVRecovery ($vm.Id.ToString('D').ToLowerInvariant() -ceq $expected.vmId -and -not $vm.IsClustered)
        $settings = Get-HyperVRecoveryCurrentSettings $vm; $Owner.PendingSettings = $settings
        Assert-HyperVRecovery ($settings.ConfigurationID -ceq $expected.configurationId -and $settings.CreationTime.ToUniversalTime().ToString('o') -ceq $expected.creationTime)
        $metadata = Get-HyperVRecoveryMetadata $Owner $expected.path
        $vhd = Get-VHD -Path $expected.path -ErrorAction Stop; $Owner.PendingVhd = $vhd
        $held = [pscustomobject]@{ Object = $vm; Settings = $settings; Metadata = $metadata; Vhd = $vhd; Expected = $expected }
        $Owner.Protected.Add($held); $Owner.PendingVm = $null; $Owner.PendingSettings = $null; $Owner.PendingVhd = $null
        Assert-HyperVRecoveryProtectedResource $Owner $held
        if ($expected.role -ceq 'target') { Assert-HyperVRecovery ($targetFiles.Add($metadata.Volume + ':' + $metadata.FileId)) }
    }
    # External catalog/escrow/control may share trusted K storage, but never any restored target.
    foreach ($held in $Owner.Protected) {
        if ($held.Expected.role -ceq 'external') { Assert-HyperVRecovery (-not $targetFiles.Contains($held.Metadata.Volume + ':' + $held.Metadata.FileId)) }
    }
}

function Assert-HyperVRecoveryProtectedResource($Owner, $Held) {
    $expected = $Held.Expected; $vm = Get-VM -Id $Held.Object.Id -ErrorAction Stop
    Assert-HyperVRecoveryProperties $vm @('Id', 'IsClustered')
    Assert-HyperVRecovery ($vm.Id -eq $Held.Object.Id -and -not $vm.IsClustered)
    Assert-HyperVRecovery (@(Get-VMSnapshot -VM $vm -ErrorAction Stop).Count -eq 0)
    Assert-HyperVRecoveryNoReplication $vm
    $settings = Get-HyperVRecoveryCurrentSettings $vm
    Assert-HyperVRecovery ($settings.ConfigurationID -ceq $expected.configurationId -and $settings.CreationTime.ToUniversalTime().ToString('o') -ceq $expected.creationTime)
    $drives = @(Get-VMHardDiskDrive -VM $vm -ErrorAction Stop | Select-Object -First 65)
    Assert-HyperVRecovery ($drives.Count -le 64 -and @($drives | Where-Object { $_.Path -ceq $expected.path }).Count -eq 1)
    Assert-HyperVRecoveryMetadata $Owner $Held.Metadata
    Assert-HyperVRecovery ($Held.Metadata.Volume -ceq $expected.volume -and $Held.Metadata.FileId -ceq $expected.fileId -and $Held.Metadata.Created -ceq $expected.created)
    $vhd = Get-VHD -Path $expected.path -ErrorAction Stop
    Assert-HyperVRecovery ([Guid]::Parse($vhd.DiskIdentifier.ToString()).ToString('D').ToLowerInvariant() -ceq $expected.diskIdentifier)
    Assert-HyperVRecovery ([string]::IsNullOrEmpty($vhd.ParentPath) -and $vhd.VhdFormat.ToString() -ceq 'VHDX')
    Assert-HyperVRecovery (@('Fixed', 'Dynamic') -ccontains $vhd.VhdType.ToString())
}

function New-HyperVRecoveryCaptureObservation {
    return [pscustomobject]@{ ExportReference = $null; BindingSha256 = $null; ExportEffectSha256 = $null;
        ReaderScriptSha256 = $null; Directory = $null; Started = 0L; CapturedAt = $null;
        Jobs = [Collections.Generic.List[object]]::new(); PendingJob = $null;
        Directories = [Collections.Generic.List[object]]::new(); PendingHandle = $null;
        Files = [Collections.Generic.List[object]]::new(); PendingFile = $null; PendingStream = $null;
        ReaderFile = $null; ReaderMetadata = $null; InventoryFile = $null; InventoryMetadata = $null;
        InventorySha256 = $null; InventoryRows = [Collections.Generic.List[object]]::new(); TotalBytes = 0L;
        HashBatch = $null; Associations = [Collections.Generic.List[object]]::new();
        Completed = $false; Failed = $false; ErrorRecord = $null }
}

function Assert-HyperVRecoveryCaptureTopology($Capture, [string]$PrincipalSid) {
    Assert-HyperVRecoveryFields $Capture @('exportReference','exportParent','readerScriptSha256')
    Assert-HyperVRecovery ($Capture.exportReference -is [string] -and $Capture.exportReference -cmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' -and
        -not $Capture.exportReference.EndsWith('.'))
    Assert-HyperVRecoveryDigest $Capture.readerScriptSha256
    Assert-HyperVRecovery ($Capture.exportParent -is [string])
    Assert-HyperVExecutionSourceProtectedPath $Capture.exportParent $PrincipalSid
    $security=Get-Acl -LiteralPath $Capture.exportParent -ErrorAction Stop
    Assert-HyperVRecovery $security.AreAccessRulesProtected
    Assert-HyperVRecoveryExportAcl $security $PrincipalSid
    $item = Get-Item -LiteralPath $Capture.exportParent -Force -ErrorAction Stop
    Assert-HyperVRecovery ($item.PSIsContainer -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0)
    Assert-HyperVRecovery (-not $Capture.exportParent.Equals($script:HyperVRecoveryRoot,[StringComparison]::OrdinalIgnoreCase) -and
        -not $Capture.exportParent.StartsWith((Join-Path $script:HyperVRecoveryRoot 'claims') + '\',[StringComparison]::OrdinalIgnoreCase) -and
        -not $Capture.exportParent.Equals((Join-Path $script:HyperVRecoveryRoot 'claims'),[StringComparison]::OrdinalIgnoreCase))
}

function Assert-HyperVRecoveryCaptureBudget($Capture) {
    Assert-HyperVRecovery (-not $Capture.Failed -and $Capture.Started -gt 0)
    $elapsed = ([Diagnostics.Stopwatch]::GetTimestamp() - $Capture.Started) / [double][Diagnostics.Stopwatch]::Frequency
    Assert-HyperVRecovery ($elapsed -ge 0 -and $elapsed -lt 3600)
}

function Assert-HyperVRecoveryExportDestination($Owner, [string]$Directory) {
    foreach ($source in $Owner.Sources) {
        Assert-HyperVRecoveryProperties $source.Object @('ConfigurationLocation','SnapshotFileLocation','SmartPagingFilePath')
        foreach ($property in @('ConfigurationLocation','SnapshotFileLocation','SmartPagingFilePath')) {
            $path = $source.Object.$property
            Assert-HyperVRecovery ($path -is [string] -and -not [string]::IsNullOrEmpty($path))
            Assert-HyperVExecutionSourceLocalPath $path
            $path = $path.TrimEnd('\'); $destination = $Directory.TrimEnd('\')
            Assert-HyperVRecovery (-not $destination.Equals($path,[StringComparison]::OrdinalIgnoreCase) -and
                -not $destination.StartsWith($path+'\',[StringComparison]::OrdinalIgnoreCase) -and
                -not $path.StartsWith($destination+'\',[StringComparison]::OrdinalIgnoreCase))
        }
    }
}

function Start-HyperVRecoveryOriginalExport($Owner, $Payload) {
    Assert-HyperVRecoveryOwner $Owner
    Assert-HyperVRecovery (($Owner.Topology.version -eq 2 -or $Owner.Topology.version -eq 3) -and $Owner.Phase -ceq 'excluded' -and $null -eq $Owner.Capture)
    Assert-HyperVRecoveryOriginals $Owner
    $spec = $Owner.Topology.capture; Assert-HyperVRecoveryCaptureTopology $spec $Owner.PrincipalSid
    Assert-HyperVRecovery ($Payload.exportReference -ceq $spec.exportReference -and $Payload.readerScriptSha256 -ceq $spec.readerScriptSha256)
    Assert-HyperVRecoveryDigest $Payload.bindingSha256
    Assert-HyperVRecovery ((Get-HyperVRecoverySha (ConvertTo-HyperVRecoveryBytes $Payload.claim)) -ceq
        (Get-HyperVRecoverySha (ConvertTo-HyperVRecoveryBytes $Owner.CoreClaim)))
    $capture = New-HyperVRecoveryCaptureObservation; $Owner.Capture = $capture
    $capture.Started = [Diagnostics.Stopwatch]::GetTimestamp()
    $capture.ExportReference = $spec.exportReference; $capture.BindingSha256 = $Payload.bindingSha256
    $capture.ExportEffectSha256 = $Payload.accepted.sha256; $capture.ReaderScriptSha256 = $spec.readerScriptSha256
    $capture.Directory = Join-Path $spec.exportParent $spec.exportReference
    try {
        Assert-HyperVRecoveryExportDestination $Owner $capture.Directory
        $reader = Join-Path $script:HyperVRecoveryRoot 'Read-HyperVRecoveryExport.ps1'
        Assert-HyperVExecutionSourceProtectedPath $reader $Owner.PrincipalSid
        $capture.ReaderFile = [IO.File]::Open($reader,'Open','Read','Read')
        $capture.ReaderMetadata = Get-HyperVRecoveryMetadata $Owner $reader
        Assert-HyperVRecovery ((Get-HyperVRecoverySha (Read-HyperVRecoveryHeldBytes $capture.ReaderFile 262144)) -ceq $capture.ReaderScriptSha256)
        # Permanent accepted record precedes exclusive output creation and EVERY original job.
        $key = 'physical-export|' + $Owner.Topology.selectionSha256
        Write-HyperVRecoveryRecord $Owner ((Get-HyperVRecoverySha ([Text.Encoding]::UTF8.GetBytes($key))) + '.json') ([ordered]@{
            version=1; kind='permanent-original-physical-export'; claim=$Owner.CoreClaim; accepted=$Payload.accepted;
            selectionSha256=$Owner.Topology.selectionSha256; bindingSha256=$capture.BindingSha256;
            exportReference=$capture.ExportReference; readerScriptSha256=$capture.ReaderScriptSha256 })
        [GaiaHyperVRecoveryMetadata]::CreateDirectoryNew($capture.Directory)
        Assert-HyperVExecutionSourceProtectedPath $capture.Directory $Owner.PrincipalSid
        foreach ($source in $Owner.Sources) {
            Assert-HyperVRecoveryCaptureBudget $capture
            Assert-HyperVRecoveryOriginals $Owner
            $path = Join-Path $capture.Directory $source.Expected.id
            [GaiaHyperVRecoveryMetadata]::CreateDirectoryNew($path)
            Assert-HyperVExecutionSourceProtectedPath $path $Owner.PrincipalSid
            # VMObject parameter set: actual retained original, never name/ID reacquisition.
            $capture.PendingJob = Export-VM -VM $source.Object -Path $path -AsJob -Confirm:$false -ErrorAction Stop
            $rootJob = Register-HyperVRecoveryOriginalJob $capture $capture.PendingJob
            $rootJob.Source = $source
            Assert-HyperVRecoveryCaptureBudget $capture
        }
        Assert-HyperVRecoveryOriginals $Owner
    } catch { Keep-HyperVRecoveryCaptureFailure $capture $_; throw }
}

function Keep-HyperVRecoveryCaptureFailure($Capture, $Record) {
    if ($null -eq $Capture.ErrorRecord) { $Capture.ErrorRecord = $Record }
    $Capture.Failed = $true
}

function Register-HyperVRecoveryOriginalJob($Capture, $Job, $Parent = $null) {
    # Keep the actual returned job before interface access or graph bookkeeping can throw.
    $Capture.PendingJob = $Job
    Assert-HyperVRecovery ($Job -is [Management.Automation.Job])
    foreach ($known in $Capture.Jobs) {
        if ([object]::ReferenceEquals($known.Original, $Job)) {
            Assert-HyperVRecovery ([object]::ReferenceEquals($known.Parent, $Parent))
            $Capture.PendingJob = $null; return $known
        }
    }
    Assert-HyperVRecovery ($Capture.Jobs.Count -lt 64)
    $held = [pscustomobject]@{ Original = $Job; Streams = [Collections.Generic.List[object]]::new();
        Children = $null; ChildReferences = [Collections.Generic.List[object]]::new(); Parent = $Parent; Source = $null;
        Finished = $null; State = $null; Terminal = $false }
    $Capture.Jobs.Add($held); $Capture.PendingJob = $null
    # These are original collections, not Receive-Job output, copied job IDs or replacement Jobs.
    foreach ($name in @('Output','Error','Warning','Verbose','Debug','Information','Progress')) {
        Assert-HyperVRecoveryProperties $Job @($name)
        $stream = $Job.$name
        $held.Streams.Add([pscustomobject]@{ Name = $name; Original = $stream; LastCount = 0;
            Records = [Collections.Generic.List[object]]::new(); PendingRecord = $null; Terminal = $null })
        Assert-HyperVRecovery ($null -ne $stream -and $null -ne $stream.PSObject.Properties['IsOpen'] -and $null -ne $stream.PSObject.Properties['Count'])
    }
    $held.Children = $Job.ChildJobs; $held.Finished = $Job.Finished
    Assert-HyperVRecovery ($null -ne $held.Children -and $null -ne $held.Finished)
    return $held
}

function Get-HyperVRecoveryProgressObservation($Record) {
    Assert-HyperVRecovery ($Record -is [Management.Automation.ProgressRecord])
    return [ordered]@{ ActivityId=$Record.ActivityId; ParentActivityId=$Record.ParentActivityId;
        Activity=$Record.Activity; StatusDescription=$Record.StatusDescription; CurrentOperation=$Record.CurrentOperation;
        PercentComplete=$Record.PercentComplete; SecondsRemaining=$Record.SecondsRemaining; RecordType=$Record.RecordType }
}

function Observe-HyperVRecoveryOriginalJobStream($Stream, $Job) {
    Assert-HyperVRecovery ([object]::ReferenceEquals($Job.($Stream.Name), $Stream.Original))
    if ($Stream.Name -ceq 'Progress') {
        Assert-HyperVRecovery ($Stream.Original -is [Management.Automation.PSDataCollection[Management.Automation.ProgressRecord]])
    }
    $count = $Stream.Original.Count; $isOpen = $Stream.Original.IsOpen
    Assert-HyperVRecovery ($count -is [int] -and $count -ge $Stream.LastCount -and $count -le 1024 -and $isOpen -is [bool])
    if ($Stream.Name -cne 'Progress') { Assert-HyperVRecovery ($count -eq 0) }
    for ($index = 0; $index -lt $count; $index++) {
        $record = $Stream.Original[$index]
        if ($index -lt $Stream.Records.Count) {
            Assert-HyperVRecovery ([object]::ReferenceEquals($record, $Stream.Records[$index]))
        } else {
            Assert-HyperVRecovery ($null -eq $Stream.Terminal)
            $Stream.PendingRecord = $record
            $Stream.Records.Add($record); $Stream.PendingRecord = $null
        }
        Assert-HyperVRecovery ($Stream.Name -ceq 'Progress' -and $record -is [Management.Automation.ProgressRecord])
    }
    if ($null -ne $Stream.Terminal) {
        Assert-HyperVRecovery (-not $isOpen -and $count -eq $Stream.Terminal.Count)
        for ($index = 0; $index -lt $count; $index++) {
            $current = Get-HyperVRecoveryProgressObservation $Stream.Records[$index]
            $expected = $Stream.Terminal.Progress[$index]
            foreach ($name in $expected.Keys) { Assert-HyperVRecovery ([object]::Equals($current[$name], $expected[$name])) }
        }
    }
    $Stream.LastCount = $count
    return (-not $isOpen)
}

function Save-HyperVRecoveryTerminalJobStream($Stream) {
    if ($null -ne $Stream.Terminal) { return }
    $progress = [Collections.Generic.List[object]]::new()
    foreach ($record in $Stream.Records) { $progress.Add((Get-HyperVRecoveryProgressObservation $record)) }
    $Stream.Terminal = [pscustomobject]@{ Count=$Stream.LastCount; Progress=$progress }
}

function Observe-HyperVRecoveryOriginalJobs($Capture) {
    Assert-HyperVRecovery (-not $Capture.Failed -and $Capture.Jobs.Count -gt 0)
    $terminal = $true
    # New child jobs are registered from the SAME retained original parent's collection only.
    for ($index = 0; $index -lt $Capture.Jobs.Count; $index++) {
        $held = $Capture.Jobs[$index]; $job = $held.Original
        Assert-HyperVRecovery ([object]::ReferenceEquals($job.ChildJobs, $held.Children) -and [object]::ReferenceEquals($job.Finished, $held.Finished))
        Assert-HyperVRecovery ($held.Children.Count -le 64)
        Assert-HyperVRecovery ($held.Children.Count -ge $held.ChildReferences.Count)
        for ($childIndex = 0; $childIndex -lt $held.Children.Count; $childIndex++) {
            $child = $held.Children[$childIndex]
            [void](Register-HyperVRecoveryOriginalJob $Capture $child $job)
            if ($childIndex -lt $held.ChildReferences.Count) {
                Assert-HyperVRecovery ([object]::ReferenceEquals($child, $held.ChildReferences[$childIndex]))
            } else {
                Assert-HyperVRecovery (-not $held.Terminal)
                $held.ChildReferences.Add($child)
            }
        }
        $state = $job.JobStateInfo; $held.State = $state
        Assert-HyperVRecovery ($null -ne $state -and $null -eq $state.Reason)
        $name = $state.State.ToString()
        Assert-HyperVRecovery (@('NotStarted','Running','Completed') -ccontains $name)
        $finished = $held.Finished.WaitOne(0)
        $closed = $true
        foreach ($stream in $held.Streams) {
            if (-not (Observe-HyperVRecoveryOriginalJobStream $stream $job)) { $closed = $false }
        }
        $complete = $name -ceq 'Completed' -and $finished -and $closed
        if ($held.Terminal) { Assert-HyperVRecovery $complete }
        if ($complete) { foreach ($stream in $held.Streams) { Save-HyperVRecoveryTerminalJobStream $stream } }
        $held.Terminal = $complete
        if (-not $complete) { $terminal = $false }
    }
    # Finished alone is not success. Permitted original progress may remain unread;
    # HasMoreData is not an authority and no stream is cleared or consumed.
    return $terminal
}

function Assert-HyperVRecoveryCaptureClosed($Capture) {
    Assert-HyperVRecovery ($null -eq $Capture -or ($Capture.Completed -and -not $Capture.Failed -and $null -eq $Capture.PendingJob -and
        $null -eq $Capture.PendingFile -and $null -eq $Capture.PendingStream))
    if ($null -ne $Capture) { Assert-HyperVRecovery (Observe-HyperVRecoveryOriginalJobs $Capture) }
}

function Open-HyperVRecoveryExportDirectory($Owner, [string]$Path) {
    $capture = $Owner.Capture
    Assert-HyperVExecutionSourceLocalPath $Path
    Assert-HyperVRecovery ($capture.Directories.Count -lt 256)
    $capture.PendingHandle = [GaiaHyperVRecoveryMetadata]::OpenFrozenDirectory($Path)
    $held = [pscustomobject]@{ Handle=$capture.PendingHandle; Path=$Path; Info=$null }
    $Owner.Handles.Add($held.Handle); $capture.Directories.Add($held); $capture.PendingHandle=$null
    $held.Info = [GaiaHyperVRecoveryMetadata]::Read($held.Handle)
    Assert-HyperVRecovery (($held.Info.Attributes -band 0x410) -eq 0x10)
    Assert-HyperVExecutionSourceProtectedPath $Path $Owner.PrincipalSid
    return $held
}

function Assert-HyperVRecoveryExportSecurity($Stream, [string]$PrincipalSid) {
    $security = $Stream.GetAccessControl()
    Assert-HyperVRecoveryExportAcl $security $PrincipalSid
}

function Assert-HyperVRecoveryExportAcl($Security, [string]$PrincipalSid) {
    $allowed = @('S-1-5-18','S-1-5-32-544',$PrincipalSid)
    Assert-HyperVRecovery ($allowed -contains $Security.GetOwner([Security.Principal.SecurityIdentifier]).Value)
    $rules=@($Security.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
    $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    Assert-HyperVRecovery ($rules.Count -eq 3) # Also rejects a null-DACL/no-rules public grant.
    foreach ($rule in $rules) {
        Assert-HyperVRecovery ($rule.AccessControlType -eq 'Allow' -and $allowed -contains $rule.IdentityReference.Value -and
            $rule.FileSystemRights -eq [Security.AccessControl.FileSystemRights]::FullControl -and $seen.Add($rule.IdentityReference.Value))
    }
    Assert-HyperVRecovery ($seen.SetEquals([string[]]$allowed))
}

function Open-HyperVRecoveryExportFile($Owner, [string]$Path, $Source) {
    $capture = $Owner.Capture; Assert-HyperVRecovery ($capture.Files.Count -lt 256)
    Assert-HyperVExecutionSourceLocalPath $Path
    $capture.PendingFile = [GaiaHyperVRecoveryMetadata]::OpenPayloadRead($Path)
    $row = [pscustomobject]@{ Handle=$capture.PendingFile; Stream=$null; Metadata=$null; Info=$null; Path=$Path; Source=$Source; File=$null }
    $capture.Files.Add($row); $capture.PendingFile=$null
    $capture.PendingStream = [IO.FileStream]::new($row.Handle,[IO.FileAccess]::Read,65536,$false)
    $row.Stream=$capture.PendingStream; $capture.PendingStream=$null
    $row.Info=[GaiaHyperVRecoveryMetadata]::Read($row.Handle)
    Assert-HyperVRecovery (($row.Info.Attributes -band 0x410) -eq 0 -and $row.Info.Links -eq 1)
    Assert-HyperVRecoveryExportSecurity $row.Stream $Owner.PrincipalSid
    $row.Metadata=Get-HyperVRecoveryMetadata $Owner $Path
    Assert-HyperVRecovery ($row.Stream.Length -gt 0 -and $row.Stream.Length -le 1099511627776)
    $capture.TotalBytes += $row.Stream.Length; Assert-HyperVRecovery ($capture.TotalBytes -le 1099511627776)
    return $row
}

function Get-HyperVRecoveryExportAssociation($Owner, $Row, [int]$Ordinal) {
    $source=$Row.Source; $extension=[IO.Path]::GetExtension($Row.Path).ToLowerInvariant(); $kind='runtime'; $disk=$null; $components=@()
    if ($extension -ceq '.vmcx') {
        Assert-HyperVRecovery ([IO.Path]::GetFileNameWithoutExtension($Row.Path).ToLowerInvariant() -ceq $source.Expected.id)
        $kind='configuration'
    } elseif ($extension -ceq '.vhdx') {
        $actual=Get-VHD -Path $Row.Path -ErrorAction Stop
        Assert-HyperVRecovery ([string]::IsNullOrEmpty($actual.ParentPath) -and $actual.VhdFormat.ToString() -ceq 'VHDX')
        Assert-HyperVRecovery (@('Fixed','Dynamic') -ccontains $actual.VhdType.ToString())
        $matchesById=@($source.Disks | Where-Object { $_.Vhd.DiskIdentifier -eq $actual.DiskIdentifier })
        Assert-HyperVRecovery ($matchesById.Count -eq 1); $disk=$matchesById[0]; $kind='disk'
        $components=@($Owner.Topology.resources | Where-Object { $_.vmId -ceq $source.Expected.id -and $_.diskFileIds -ccontains $disk.Metadata.FileId } | ForEach-Object { $_.component })
    } else { Assert-HyperVRecovery (@('.vmrs','.vmgs') -ccontains $extension) }
    $relative=$Row.Path.Substring($Owner.Capture.Directory.Length+1).Replace('\','/')
    Assert-HyperVRecovery ($relative.Length -gt 0 -and $relative.Length -le 1024)
    Assert-HyperVRecoveryMetadata $Owner $Row.Metadata -Frozen
    $file=[ordered]@{ordinal=$Ordinal;relativeName=$relative;sourceVmId=$source.Expected.id;kind=$kind;
        sourceDiskFileId=$(if($null -ne $disk){$disk.Metadata.FileId}else{'none'});bytes=$Row.Stream.Length;sha256=$null;
        nativeFileIdentity=[ordered]@{volume=$Row.Metadata.Volume;fileId=$Row.Metadata.FileId;created=$Row.Metadata.Created}}
    $Row.File=$file
    $originalVm=[ordered]@{id=$source.Expected.id;configurationId=$source.Expected.configurationId;creationTime=$source.Expected.creationTime}
    $originalDisk=$null
    if($null -ne $disk){$originalDisk=[ordered]@{volume=$disk.Metadata.Volume;fileId=$disk.Metadata.FileId;created=$disk.Metadata.Created;
        diskIdentifier=$disk.Vhd.DiskIdentifier.ToString('D').ToLowerInvariant();controllerType=$disk.Drive.ControllerType.ToString();
        controllerNumber=$disk.Drive.ControllerNumber;controllerLocation=$disk.Drive.ControllerLocation}}
    return [ordered]@{file=$file;originalVm=$originalVm;originalDisk=$originalDisk;components=$components}
}

function Find-HyperVRecoveryExportFiles($Owner) {
    foreach($source in $Owner.Sources){
        $pending=[Collections.Generic.List[string]]::new();$pending.Add((Join-Path $Owner.Capture.Directory $source.Expected.id))
        $paths=[Collections.Generic.List[string]]::new()
        while($pending.Count -gt 0){
            $directory=$pending[0];$pending.RemoveAt(0)
            [void](Open-HyperVRecoveryExportDirectory $Owner $directory)
            $items=@(Get-ChildItem -LiteralPath $directory -Force -ErrorAction Stop | Select-Object -First 513)
            Assert-HyperVRecovery ($items.Count -le 512)
            foreach($item in $items){
                Assert-HyperVRecovery (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0)
                if($item.PSIsContainer){$pending.Add($item.FullName)}else{$paths.Add($item.FullName)}
                Assert-HyperVRecovery ($pending.Count -le 256 -and $paths.Count -le 256)
            }
            Assert-HyperVRecoveryCaptureBudget $Owner.Capture
        }
        $paths.Sort([StringComparer]::Ordinal)
        foreach($path in $paths){[void](Open-HyperVRecoveryExportFile $Owner $path $source)}
    }
}

function Assert-HyperVRecoveryExportInventory($Owner) {
    $capture=$Owner.Capture;Assert-HyperVRecovery ($capture.Files.Count -gt 0 -and $capture.Files.Count -le 256)
    $native=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach($row in $capture.Files){Assert-HyperVRecovery ($native.Add($row.Metadata.Volume+':'+$row.Metadata.FileId))}
    foreach($source in $Owner.Sources){
        $files=@($capture.Files|Where-Object {[object]::ReferenceEquals($_.Source,$source)})
        Assert-HyperVRecovery (@($files|Where-Object {$_.File.kind -ceq 'configuration'}).Count -eq 1)
        foreach($disk in $source.Disks){Assert-HyperVRecovery (@($files|Where-Object {$_.File.kind -ceq 'disk' -and $_.File.sourceDiskFileId -ceq $disk.Metadata.FileId}).Count -eq 1)}
        Assert-HyperVRecovery (@($files|Where-Object {$_.File.kind -ceq 'disk'}).Count -eq $source.Disks.Count)
    }
}

function Complete-HyperVRecoveryExportInventory($Owner) {
    $capture=$Owner.Capture;Assert-HyperVRecovery (-not $capture.Completed -and (Observe-HyperVRecoveryOriginalJobs $capture))
    Assert-HyperVRecoveryCaptureBudget $capture;Assert-HyperVRecoveryOriginals $Owner
    if($null -eq $capture.HashBatch){
        Find-HyperVRecoveryExportFiles $Owner
        for($ordinal=0;$ordinal -lt $capture.Files.Count;$ordinal++){
            $capture.Associations.Add((Get-HyperVRecoveryExportAssociation $Owner $capture.Files[$ordinal] $ordinal))
        }
        Assert-HyperVRecoveryExportInventory $Owner
        $streams=[IO.FileStream[]]@($capture.Files|ForEach-Object {$_.Stream})
        $sizes=[long[]]@($capture.Files|ForEach-Object {$_.Stream.Length})
        $capture.HashBatch=[GaiaHyperVRecoveryMetadata+PayloadHashBatch]::new($streams,$sizes)
        $capture.HashBatch.Start() # Actual task is retained on this original batch before return.
    }
    Assert-HyperVRecovery ($capture.HashBatch.Started -and $null -ne $capture.HashBatch.Actual)
    if(-not $capture.HashBatch.Actual.IsCompleted){return}
    $digests=[string[]]@($capture.HashBatch.Actual.GetAwaiter().GetResult())
    Assert-HyperVRecovery ($null -eq $capture.HashBatch.Failure -and $digests.Length -eq $capture.Files.Count)
    for($ordinal=0;$ordinal -lt $capture.Files.Count;$ordinal++){
        Assert-HyperVRecovery ([object]::ReferenceEquals($capture.Files[$ordinal].Stream,$capture.HashBatch.Originals[$ordinal]))
        Assert-HyperVRecoveryMetadata $Owner $capture.Files[$ordinal].Metadata -Frozen
        Assert-HyperVRecoveryDigest $digests[$ordinal]
        $capture.Files[$ordinal].File.sha256=$digests[$ordinal]
    }
    $hash=[Security.Cryptography.SHA256]::Create()
    try{
        for($ordinal=0;$ordinal -lt $capture.Files.Count;$ordinal++){
            $row=$capture.Associations[$ordinal]
            $bytes=ConvertTo-HyperVRecoveryBytes $row;$encoded=[Convert]::ToBase64String($bytes)
            Assert-HyperVRecovery ([Text.Encoding]::UTF8.GetByteCount('"'+$encoded+'",') -le 1792)
            $length=[BitConverter]::GetBytes([uint32]$bytes.Length);if([BitConverter]::IsLittleEndian){[Array]::Reverse($length)}
            [void]$hash.TransformBlock($length,0,4,$length,0);[void]$hash.TransformBlock($bytes,0,$bytes.Length,$bytes,0)
            $capture.InventoryRows.Add($encoded)
        }
        [void]$hash.TransformFinalBlock([byte[]]::new(0),0,0)
        $capture.InventorySha256=([BitConverter]::ToString($hash.Hash)).Replace('-','').ToLowerInvariant()
    }finally{$hash.Dispose()}
    Assert-HyperVRecoveryExportInventory $Owner;Assert-HyperVRecoveryOriginals $Owner
    $capture.CapturedAt=[DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    Write-HyperVRecoveryExportInventory $Owner
    Assert-HyperVRecoveryCaptureBudget $capture;Assert-HyperVRecoveryOriginals $Owner
    $capture.Completed=$true
}

function Write-HyperVRecoveryExportInventory($Owner) {
    $capture=$Owner.Capture
    $value=[ordered]@{version=1;selectionSha256=$Owner.Topology.selectionSha256;exportReference=$capture.ExportReference;
        bindingSha256=$capture.BindingSha256;exportEffectSha256=$capture.ExportEffectSha256;readerScriptSha256=$capture.ReaderScriptSha256;
        controllerScriptSha256=$Owner.ScriptSha256;topologySha256=$Owner.TopologySha256;topologyTemplateSha256=$Owner.TopologyTemplateSha256;hostUuid=$Owner.Topology.hostUuid;principalSid=$Owner.PrincipalSid;
        capturedAt=$capture.CapturedAt;inventorySha256=$capture.InventorySha256;rows=@($capture.InventoryRows)}
    $bytes=ConvertTo-HyperVRecoveryBytes $value;Assert-HyperVRecovery ($bytes.Length -le 524288)
    $path=Join-Path $capture.Directory 'inventory.json'
    $capture.InventoryFile=[IO.FileStream]::new($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::Read,65536,[IO.FileOptions]::WriteThrough)
    $capture.InventoryFile.Write($bytes,0,$bytes.Length);$capture.InventoryFile.Flush($true)
    $capture.InventoryMetadata=Get-HyperVRecoveryMetadata $Owner $path
    Assert-HyperVRecoveryMetadata $Owner $capture.InventoryMetadata -Frozen
}

function Observe-HyperVRecoveryOriginalExport($Owner, $Payload) {
    Assert-HyperVRecoveryOwner $Owner
    Assert-HyperVRecovery (($Owner.Topology.version -eq 2 -or $Owner.Topology.version -eq 3) -and $Owner.Phase -ceq 'excluded' -and $null -ne $Owner.Capture)
    $capture=$Owner.Capture
    Assert-HyperVRecovery ($Payload.exportReference -ceq $capture.ExportReference -and $Payload.exportEffectSha256 -ceq $capture.ExportEffectSha256)
    try {
        Assert-HyperVRecoveryOriginals $Owner
        Assert-HyperVRecoveryMetadata $Owner $capture.ReaderMetadata -Frozen
        if(-not $capture.Completed){
            Assert-HyperVRecoveryCaptureBudget $capture
            if(Observe-HyperVRecoveryOriginalJobs $capture){Complete-HyperVRecoveryExportInventory $Owner}
        }else{Assert-HyperVRecoveryCaptureClosed $capture}
    }catch{Keep-HyperVRecoveryCaptureFailure $capture $_;throw}
}

function Get-HyperVRecoveryExportStatus($Owner) {
    $capture=$Owner.Capture
    Assert-HyperVRecovery ($null -ne $capture -and -not $capture.Failed)
    return [ordered]@{exportReference=$capture.ExportReference;bindingSha256=$capture.BindingSha256;
        exportEffectSha256=$capture.ExportEffectSha256;readerScriptSha256=$capture.ReaderScriptSha256;
        state=$(if($capture.Completed){'completed'}else{'running'});
        capturedAt=$(if($capture.Completed){$capture.CapturedAt}else{'none'});
        inventorySha256=$(if($capture.Completed){$capture.InventorySha256}else{'0'*64});
        entryCount=$(if($capture.Completed){$capture.Files.Count}else{0});totalBytes=$(if($capture.Completed){$capture.TotalBytes.ToString()}else{'0'})}
}

function Assert-HyperVRecoveryExportPage($Owner, $Payload) {
    Observe-HyperVRecoveryOriginalExport $Owner $Payload
    Assert-HyperVRecovery ($Owner.Capture.Completed -and $Payload.page -is [int] -and $Payload.page -ge 0 -and $Payload.page -lt 32)
    Assert-HyperVRecovery ($Payload.page*8 -lt $Owner.Capture.InventoryRows.Count)
}

function Assert-HyperVRecoveryCaptureReplyBytes($Reply, [byte[]]$Bytes) {
    $wire=$Bytes.Length+1 # Capture replies use exactly one explicit LF, never platform WriteLine.
    if($Reply.operation -ceq 'export-inventory'){
        Assert-HyperVRecovery ($wire -le 16384)
        $rows=0
        foreach($row in $Reply.rows){
            $count=[Text.Encoding]::UTF8.GetByteCount('"'+$row+'",')
            Assert-HyperVRecovery ($row -is [string] -and $row -cmatch '^[A-Za-z0-9+/]*={0,2}$' -and $count -le 1792)
            $rows+=$count
        }
        Assert-HyperVRecovery ($Reply.rows.Count -ge 1 -and $Reply.rows.Count -le 8 -and $wire-$rows -le 2048)
    }else{Assert-HyperVRecovery ($wire -le 2048)}
}

function Assert-HyperVRecoveryCaptureOriginals($Owner) {
    $capture=$Owner.Capture;Assert-HyperVRecoveryCaptureClosed $capture
    foreach($file in $capture.Files){
        Assert-HyperVRecovery ($file.Stream.CanRead -and -not $file.Handle.IsClosed -and [object]::ReferenceEquals($file.Handle,$file.Stream.SafeFileHandle))
        Assert-HyperVRecoveryMetadata $Owner $file.Metadata -Frozen
    }
    foreach($directory in $capture.Directories){
        $info=[GaiaHyperVRecoveryMetadata]::Read($directory.Handle)
        Assert-HyperVRecovery (($info.Attributes -band 0x410) -eq 0x10)
        foreach($field in @('Volume','FileHigh','FileLow','CreationHigh','CreationLow')){Assert-HyperVRecovery ($info.$field -eq $directory.Info.$field)}
    }
    Assert-HyperVRecoveryMetadata $Owner $capture.InventoryMetadata -Frozen
    Assert-HyperVRecoveryMetadata $Owner $capture.ReaderMetadata -Frozen
}

function Open-HyperVRecoveryDeployment {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    if ($null -ne $script:HyperVRecoveryEntry) { $script:HyperVRecoveryEntry.Identity = $identity }
    $owner = [pscustomobject]@{ PrincipalSid = $identity.User.Value; Topology = $null; TopologyFile = $null; TopologySha256 = $null; TopologyTemplateSha256 = $null;
        ScriptSha256 = $null; ScriptFile = $null; ScriptMetadata = $null; TopologyMetadata = $null;
        Sources = [Collections.Generic.List[object]]::new(); Protected = [Collections.Generic.List[object]]::new(); Handles = [Collections.Generic.List[object]]::new();
        Modules = [Collections.Generic.List[object]]::new();
        Records = [Collections.Generic.List[object]]::new(); PendingHandle = $null; PendingRecord = $null;
        PendingVm = $null; PendingSettings = $null; PendingDrive = $null; PendingVhd = $null;
        Phase = 'observed'; Closed = $false; Refused = $false; Sequence = 0; CoreClaim = $null; OriginalSha256 = $null;
        ErrorRecord = $null; DiagnosticError = $null; PendingImage = $null; PendingImages = $null; PendingStorage = $null; PendingStorageObservation = $null;
        Capture = $null }
    if ($null -ne $script:HyperVRecoveryEntry) {
        Assert-HyperVRecovery ($null -eq $script:HyperVRecoveryEntry.Owner)
        $script:HyperVRecoveryEntry.Owner = $owner # Original partial owner BEFORE registration/initialization.
    }
    [void]$script:HyperVRecoveryOwners.Add($owner)
    Initialize-HyperVRecoveryDeploymentObservations $owner
    return $owner
}

function Initialize-HyperVRecoveryDeploymentObservations($owner) {
    Initialize-HyperVRecoveryMetadata
    $owner.Topology = Read-HyperVRecoveryTopology $owner
    Initialize-HyperVRecoveryModules $owner
    $uuid = @(Get-CimInstance -ClassName Win32_ComputerSystemProduct -ErrorAction Stop)
    Assert-HyperVRecovery ($uuid.Count -eq 1 -and $uuid[0].UUID.ToLowerInvariant() -ceq $owner.Topology.hostUuid)
    Assert-HyperVRecoveryManagement $owner.Topology
    Assert-HyperVRecoveryTopologyInventory $owner
    $scriptPath = Join-Path $script:HyperVRecoveryRoot 'Protect-HyperVRecoveryDeployment.ps1'
    Assert-HyperVExecutionSourceProtectedPath $scriptPath $owner.PrincipalSid
    $owner.ScriptFile = [IO.File]::Open($scriptPath, 'Open', 'Read', 'Read')
    $owner.ScriptMetadata = Get-HyperVRecoveryMetadata $owner $scriptPath
    $owner.ScriptSha256 = Get-HyperVRecoverySha (Read-HyperVRecoveryHeldBytes $owner.ScriptFile 262144)
    foreach ($source in $owner.Topology.sources) { Open-HyperVRecoverySource $owner $source }
    Open-HyperVRecoveryProtectedResources $owner
    Assert-HyperVRecoveryAttachmentGraph $owner; Assert-HyperVRecoveryResources $owner
    $owner.OriginalSha256 = Get-HyperVRecoveryOriginalSha $owner
    Assert-HyperVRecovery ($owner.OriginalSha256 -ceq $owner.Topology.originalSha256)
}

function Assert-HyperVRecoveryOriginals($Owner) {
    Assert-HyperVRecoveryOwner $Owner; Assert-HyperVRecoveryManagement $Owner.Topology
    Assert-HyperVRecoveryModules $Owner
    Assert-HyperVExecutionSourceProtectedPath $script:HyperVRecoveryRoot $Owner.PrincipalSid
    Assert-HyperVExecutionSourceProtectedPath (Join-Path $script:HyperVRecoveryRoot 'claims') $Owner.PrincipalSid
    Assert-HyperVRecoveryMetadata $Owner $Owner.TopologyMetadata -Frozen
    Assert-HyperVRecoveryMetadata $Owner $Owner.ScriptMetadata -Frozen
    Assert-HyperVRecovery ((Get-HyperVRecoverySha (Read-HyperVRecoveryHeldBytes $Owner.TopologyFile 262144)) -ceq $Owner.TopologySha256)
    if(($Owner.Topology.version -eq 2 -or $Owner.Topology.version -eq 3)){
        $raw=Read-HyperVRecoveryHeldBytes $Owner.TopologyFile 262144
        Assert-HyperVRecovery ((Get-HyperVRecoverySha $raw) -ceq $Owner.TopologySha256 -and
            (Get-HyperVRecoveryTopologyTemplateSha256 $raw) -ceq $Owner.TopologyTemplateSha256)
        $selected=[Text.UTF8Encoding]::new($false,$true).GetString($raw)|ConvertFrom-Json -ErrorAction Stop
        Assert-HyperVRecovery ($selected.selectionSha256 -ceq $Owner.Topology.selectionSha256)
    }
    Assert-HyperVRecovery ((Get-HyperVRecoverySha (Read-HyperVRecoveryHeldBytes $Owner.ScriptFile 262144)) -ceq $Owner.ScriptSha256)
    foreach ($held in $Owner.Protected) { Assert-HyperVRecoveryProtectedResource $Owner $held }
    foreach ($source in $Owner.Sources) {
        $vm = Get-VM -Id $source.Object.Id -ErrorAction Stop
        Assert-HyperVRecoveryProperties $vm @('Id', 'IsClustered', 'State', 'AutomaticStartAction')
        $settings = Get-HyperVRecoveryCurrentSettings $vm
        Assert-HyperVRecovery ($settings.ConfigurationID -ceq $source.Expected.configurationId -and $settings.CreationTime.ToUniversalTime().ToString('o') -ceq $source.Expected.creationTime)
        Assert-HyperVRecovery (-not $vm.IsClustered -and @(Get-VMSnapshot -VM $vm -ErrorAction Stop).Count -eq 0)
        Assert-HyperVRecoveryNoReplication $vm
        $drives = @(Get-VMHardDiskDrive -VM $vm -ErrorAction Stop)
        Assert-HyperVRecovery ($drives.Count -eq $source.Disks.Count)
        foreach ($disk in $source.Disks) {
            Assert-HyperVRecovery (@($drives | Where-Object { $_.Path -ceq $disk.Drive.Path -and $_.ControllerNumber -eq $disk.Drive.ControllerNumber -and $_.ControllerLocation -eq $disk.Drive.ControllerLocation -and $_.ControllerType -eq $disk.Drive.ControllerType }).Count -eq 1)
            $vhd = Get-VHD -Path $disk.Drive.Path -ErrorAction Stop
            Assert-HyperVRecovery ([string]::IsNullOrEmpty($vhd.ParentPath) -and $vhd.DiskIdentifier -eq $disk.Vhd.DiskIdentifier)
            Assert-HyperVRecovery ($vhd.VhdFormat -eq $disk.Vhd.VhdFormat -and $vhd.VhdType -eq $disk.Vhd.VhdType)
            $observedStorage = Get-HyperVRecoveryDiskAttachment $Owner $disk.Drive.Path $disk.Metadata $disk.Storage
            Assert-HyperVRecovery ([object]::ReferenceEquals($observedStorage, $disk.Storage)); $Owner.PendingStorage = $null
            Assert-HyperVRecoveryMetadata $Owner $disk.Metadata -Frozen:($Owner.Phase -ne 'observed')
        }
        $nics = @(Get-VMNetworkAdapter -VM $vm -ErrorAction Stop)
        Assert-HyperVRecovery ($nics.Count -eq $source.Nics.Count)
        foreach ($nic in $nics) { Assert-HyperVRecoveryNic $nic $source.Expected.nics }
        if ($Owner.Phase -ne 'observed') { Assert-HyperVRecovery ($vm.State.ToString() -ceq 'Off' -and $vm.AutomaticStartAction.ToString() -ceq 'Nothing'); Assert-HyperVRecoveryDisconnected $nics }
    }
    Assert-HyperVRecoveryAttachmentGraph $Owner
    foreach ($record in $Owner.Records) { Assert-HyperVRecoveryRecord $Owner $record }
    if($null -ne $Owner.PSObject.Properties['Capture'] -and $null -ne $Owner.Capture){
        Assert-HyperVRecovery (-not $Owner.Capture.Failed)
        if($Owner.Capture.Completed){Assert-HyperVRecoveryCaptureOriginals $Owner}
    }
}

function Assert-HyperVRecoveryDisconnected($Nics) {
    foreach ($nic in $Nics) { Assert-HyperVRecovery ([string]::IsNullOrEmpty($nic.SwitchName) -and $nic.SwitchId -eq [Guid]::Empty) }
}

function Write-HyperVRecoveryRecord($Owner, [string]$Name, $Value) {
    Assert-HyperVRecovery ($Name -cmatch '^[a-f0-9]{64}\.json$')
    $path = Join-Path (Join-Path $script:HyperVRecoveryRoot 'claims') $Name
    $stream = [IO.FileStream]::new($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite,
        [IO.FileShare]::Read, 4096, [IO.FileOptions]::WriteThrough)
    $Owner.PendingRecord = $stream; $Owner.Records.Add([pscustomobject]@{ Stream = $stream; Path = $path; Metadata = $null; Sha256 = $null }); $Owner.PendingRecord = $null
    $row = $Owner.Records[$Owner.Records.Count - 1]
    $bytes = ConvertTo-HyperVRecoveryBytes $Value
    Assert-HyperVRecovery ($bytes.Length -le 32768)
    $stream.Write($bytes, 0, $bytes.Length); $stream.Flush($true)
    $row.Metadata = Get-HyperVRecoveryMetadata $Owner $path; $row.Sha256 = Get-HyperVRecoverySha $bytes
    Assert-HyperVRecoveryRecord $Owner $row
}

function Assert-HyperVRecoveryRecord($Owner, $Record) {
    Assert-HyperVRecovery ($null -ne $Record.Metadata -and $null -ne $Record.Sha256)
    Assert-HyperVRecoveryMetadata $Owner $Record.Metadata -Frozen
    $bytes = Read-HyperVRecoveryHeldBytes $Record.Stream 32768
    Assert-HyperVRecovery ((Get-HyperVRecoverySha $bytes) -ceq $Record.Sha256)
}

function Read-HyperVRecoveryHeldBytes($Stream, [int]$Maximum) {
    Assert-HyperVRecovery ($Stream.Length -gt 0 -and $Stream.Length -le $Maximum)
    $bytes = [byte[]]::new([int]$Stream.Length); $Stream.Position = 0; $offset = 0
    while ($offset -lt $bytes.Length) { $read = $Stream.Read($bytes, $offset, $bytes.Length - $offset); Assert-HyperVRecovery ($read -gt 0); $offset += $read }
    return $bytes
}

function Protect-HyperVRecoveryOriginalSources($Owner, $Payload) {
    Assert-HyperVRecoveryOwner $Owner
    Assert-HyperVRecovery ($Owner.Phase -ceq 'observed' -and $null -eq $Owner.CoreClaim)
    Assert-HyperVRecoveryOriginals $Owner
    $Owner.CoreClaim = $Payload.claim
    $keys = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($source in $Owner.Sources) {
        [void]$keys.Add('vm|' + $Owner.Topology.hostUuid + '|' + $source.Expected.id)
        foreach ($disk in $source.Disks) { [void]$keys.Add('disk|' + $Owner.Topology.hostUuid + '|' + $disk.Metadata.Volume + '|' + $disk.Metadata.FileId) }
    }
    foreach ($key in @($keys | Sort-Object -CaseSensitive)) {
        $digest = Get-HyperVRecoverySha ([Text.Encoding]::UTF8.GetBytes($key))
        Write-HyperVRecoveryRecord $Owner ($digest + '.json') ([ordered]@{ version = 1; kind = 'permanent-original-source-hold';
            resourceKey = $key; selectionSha256 = $Owner.Topology.selectionSha256; claim = $Payload.claim; accepted = $Payload.accepted })
    }
    # Every VM's durable automatic startup denial is installed BEFORE the first power operation.
    foreach ($source in $Owner.Sources) { Set-VM -VM $source.Object -AutomaticStartAction Nothing -Confirm:$false -ErrorAction Stop }
    foreach ($source in $Owner.Sources) {
        $vm = Get-VM -Id $source.Object.Id -ErrorAction Stop
        Assert-HyperVRecovery ($vm.AutomaticStartAction.ToString() -ceq 'Nothing')
        foreach ($nic in $source.Nics) { Disconnect-VMNetworkAdapter -VMNetworkAdapter $nic -Confirm:$false -ErrorAction Stop }
    }
    foreach ($source in $Owner.Sources) { Stop-VM -VM $source.Object -TurnOff -Confirm:$false -ErrorAction Stop }
    foreach ($source in $Owner.Sources) { foreach ($disk in $source.Disks) {
        Assert-HyperVRecoveryMetadata $Owner $disk.Metadata
        $frozen = Get-HyperVRecoveryMetadata $Owner $disk.Drive.Path
        $disk.Metadata.Write = $frozen.Write; $disk.Metadata.Size = $frozen.Size # Expected own transition to stopped durable observation, never identity rebase.
        Close-HyperVRecoveryMetadataObservation $Owner $frozen
    } }
    $Owner.Phase = 'excluded'; Assert-HyperVRecoveryOriginals $Owner
}

function Retire-HyperVRecoveryOriginalSources($Owner, $Payload) {
    Assert-HyperVRecoveryOwner $Owner; Assert-HyperVRecovery ($Owner.Phase -ceq 'excluded')
    Assert-HyperVRecoveryOriginals $Owner; Assert-HyperVRecoveryDigest $Payload.authenticationSha256
    $key = 'retirement|' + $Owner.Topology.selectionSha256
    $record = [ordered]@{ version = 1; kind = 'permanent-original-source-retirement'; claim = $Owner.CoreClaim;
        authenticationSha256 = $Payload.authenticationSha256; accepted = $Payload.accepted }
    Write-HyperVRecoveryRecord $Owner ((Get-HyperVRecoverySha ([Text.Encoding]::UTF8.GetBytes($key))) + '.json') $record
    $Owner.Phase = 'source-retired'; Assert-HyperVRecoveryOriginals $Owner
}

function Read-HyperVRecoveryLine {
    $builder = [Text.StringBuilder]::new()
    while ($true) {
        $next = [Console]::In.Read(); Assert-HyperVRecovery ($next -ge 0)
        if ($next -eq 10) { break }
        Assert-HyperVRecovery ($next -ne 13 -and $builder.Length -lt 32768)
        [void]$builder.Append([char]$next)
    }
    $line = $builder.ToString(); Assert-HyperVRecovery ([Text.Encoding]::UTF8.GetByteCount($line) -lt 32768); return $line
}

function Read-HyperVRecoveryRequest($Owner, [string]$Line) {
    $value = $Line | ConvertFrom-Json -ErrorAction Stop
    Assert-HyperVRecoveryFields $value @('version', 'sequence', 'operation', 'selectionSha256', 'topologySha256', 'payload')
    Assert-HyperVRecovery ($value.version -is [int] -and $value.version -eq 1 -and $value.sequence -is [int])
    Assert-HyperVRecovery ($value.sequence -eq $Owner.Sequence + 1 -and $value.sequence -le 128)
    Assert-HyperVRecovery ($value.selectionSha256 -ceq $Owner.Topology.selectionSha256 -and $value.topologySha256 -ceq $Owner.TopologySha256)
    $fields = switch -CaseSensitive ($value.operation) {
        'hello' { @() }; 'observe' { @('selectionSha256') }; 'exclude' { @('selectionSha256', 'claim', 'accepted') }
        'assert' { @('selectionSha256', 'claim', 'phase') }; 'retire' { @('selectionSha256', 'claim', 'authenticationSha256', 'accepted') }; 'close' { @() }
        'begin-export' { @('selectionSha256','claim','accepted','exportReference','bindingSha256','readerScriptSha256') }
        'observe-export' { @('selectionSha256','claim','exportReference','exportEffectSha256') }
        'export-inventory' { @('selectionSha256','claim','exportReference','exportEffectSha256','page') }
        default { throw 'Unknown Hyper-V recovery operation' }
    }
    Assert-HyperVRecoveryFields $value.payload @($fields)
    Assert-HyperVRecoveryProtocolKeys $Line $value.operation
    if ($fields -ccontains 'selectionSha256') { Assert-HyperVRecovery ($value.payload.selectionSha256 -ceq $Owner.Topology.selectionSha256) }
    foreach ($field in @('claim', 'accepted')) { if ($fields -ccontains $field) { Assert-HyperVRecoveryReference $value.payload.$field } }
    if (@('assert','retire','begin-export','observe-export','export-inventory') -ccontains $value.operation) {
        Assert-HyperVRecovery ($null -ne $Owner.CoreClaim -and (Get-HyperVRecoverySha (ConvertTo-HyperVRecoveryBytes $value.payload.claim)) -ceq (Get-HyperVRecoverySha (ConvertTo-HyperVRecoveryBytes $Owner.CoreClaim)))
    }
    if (@('begin-export','observe-export','export-inventory') -ccontains $value.operation) {
        Assert-HyperVRecovery (($Owner.Topology.version -eq 2 -or $Owner.Topology.version -eq 3) -and $Owner.Phase -ceq 'excluded')
    }
    $Owner.Sequence = $value.sequence; return $value
}

function Assert-HyperVRecoveryReference($Reference) {
    Assert-HyperVRecoveryFields $Reference @('path', 'sha256'); Assert-HyperVRecoveryDigest $Reference.sha256
    Assert-HyperVRecovery ($Reference.path -is [string] -and $Reference.path -cmatch '^/[A-Za-z0-9_./-]+$' -and $Reference.path.Length -le 1024)
}

function Assert-HyperVRecoveryProtocolKeys([string]$Line, [string]$Operation) {
    # Fixed protocol, not a general JSON parser. Exact key cardinalities also reject duplicate,
    # escaped/case-variant fields before any effect; string references use a closed safe grammar.
    $expected = @{ version = 1; sequence = 1; operation = 1; selectionSha256 = 1; topologySha256 = 1; payload = 1 }
    if (@('observe', 'exclude', 'assert', 'retire') -ccontains $Operation) { $expected.selectionSha256 = 2 }
    if (@('exclude', 'assert', 'retire') -ccontains $Operation) { $expected.claim = 1; $expected.path = 1; $expected.sha256 = 1 }
    if (@('exclude', 'retire') -ccontains $Operation) { $expected.accepted = 1; $expected.path = 2; $expected.sha256 = 2 }
    if ($Operation -ceq 'assert') { $expected.phase = 1 }
    if ($Operation -ceq 'retire') { $expected.authenticationSha256 = 1 }
    if (@('begin-export','observe-export','export-inventory') -ccontains $Operation) {
        $expected.selectionSha256=2;$expected.claim=1;$expected.path=1;$expected.sha256=1;$expected.exportReference=1
        if($Operation -ceq 'begin-export'){$expected.accepted=1;$expected.path=2;$expected.sha256=2;$expected.bindingSha256=1;$expected.readerScriptSha256=1}
        else{$expected.exportEffectSha256=1}
        if($Operation -ceq 'export-inventory'){$expected.page=1}
    }
    $counts = @{}
    foreach ($match in [regex]::Matches($Line, '"(?<key>[^"\\]*)"\s*:')) {
        $key = $match.Groups['key'].Value
        Assert-HyperVRecovery (@($expected.Keys) -ccontains $key)
        if (-not $counts.ContainsKey($key)) { $counts[$key] = 0 }; $counts[$key]++
    }
    foreach ($key in $expected.Keys) { Assert-HyperVRecovery ($counts[$key] -eq $expected[$key]) }
}

function Get-HyperVRecoveryReply($Owner, $Request, [string]$Line) {
    $off = 0; $denied = 0; $nics = 0; $disconnected = 0; $disks = 0
    foreach ($source in $Owner.Sources) {
        $vm = Get-VM -Id $source.Object.Id -ErrorAction Stop
        if ($vm.State.ToString() -ceq 'Off') { $off++ }
        if ($vm.AutomaticStartAction.ToString() -ceq 'Nothing') { $denied++ }
        $disks += $source.Disks.Count
        foreach ($nic in @(Get-VMNetworkAdapter -VM $vm -ErrorAction Stop)) {
            $nics++; if ([string]::IsNullOrEmpty($nic.SwitchName) -and $nic.SwitchId -eq [Guid]::Empty) { $disconnected++ }
        }
    }
    $reply = [ordered]@{ version = 1; sequence = $Request.sequence; operation = $Request.operation;
        requestSha256 = Get-HyperVRecoverySha ([Text.Encoding]::UTF8.GetBytes($Line)); hostUuid = $Owner.Topology.hostUuid;
        principalSid = $Owner.PrincipalSid; scriptSha256 = $Owner.ScriptSha256; topologySha256 = $Owner.TopologySha256;
        originalSha256 = $Owner.OriginalSha256; selectionSha256 = $Owner.Topology.selectionSha256; phase = $Owner.Phase;
        sourceCount = $Owner.Sources.Count; diskCount = $disks; nicCount = $nics; offCount = $off;
        disconnectedCount = $disconnected; automaticStartDeniedCount = $denied }
    if(($Owner.Topology.version -eq 2 -or $Owner.Topology.version -eq 3)){$reply.physicalTopologyTemplateSha256=$Owner.TopologyTemplateSha256}
    if($Owner.Topology.version -eq 3){
      $original=$Owner.Sources[0]
      $reply.executionSource=[ordered]@{operationId=$Owner.Topology.operationId;sourceIdentitySha256=$Owner.Topology.sourceIdentitySha256;
        id=$original.Expected.id;configurationId=$original.Expected.configurationId;creationTime=$original.Expected.creationTime}
    }
    if(@('begin-export','observe-export','export-inventory') -ccontains $Request.operation){$reply.capture=Get-HyperVRecoveryExportStatus $Owner}
    if($Request.operation -ceq 'export-inventory'){
        $reply.page=$Request.payload.page;$reply.rows=@($Owner.Capture.InventoryRows|Select-Object -Skip ($reply.page*8) -First 8)
    }
    return $reply
}

function Invoke-HyperVRecoveryRequest($Owner, $Request) {
    Assert-HyperVRecoveryOwner $Owner
    switch -CaseSensitive ($Request.operation) {
        'hello' { Assert-HyperVRecovery ($Owner.Sequence -eq 1); Assert-HyperVRecoveryOriginals $Owner }
        'observe' { Assert-HyperVRecovery ($Owner.Phase -ceq 'observed'); Assert-HyperVRecoveryOriginals $Owner }
        'exclude' { Protect-HyperVRecoveryOriginalSources $Owner $Request.payload }
        'assert' { Assert-HyperVRecovery ($Owner.Phase -ceq $Request.payload.phase -and $Owner.Phase -cne 'observed'); Assert-HyperVRecoveryOriginals $Owner }
        'retire' { Assert-HyperVRecovery ($Owner.Topology.version -ne 3); Retire-HyperVRecoveryOriginalSources $Owner $Request.payload }
        'begin-export' { Start-HyperVRecoveryOriginalExport $Owner $Request.payload }
        'observe-export' { Observe-HyperVRecoveryOriginalExport $Owner $Request.payload }
        'export-inventory' { Assert-HyperVRecoveryExportPage $Owner $Request.payload }
        'close' { Assert-HyperVRecoveryOriginals $Owner }
        default { throw 'Unknown Hyper-V recovery operation' }
    }
}

function Close-HyperVRecoveryObservations($Owner) {
    Assert-HyperVRecoveryOwner $Owner
    if($null -ne $Owner.PSObject.Properties['Capture'] -and $null -ne $Owner.Capture){
        Assert-HyperVRecoveryCaptureOriginals $Owner
        foreach($file in $Owner.Capture.Files){$file.Stream.Dispose()}
        $Owner.Capture.InventoryFile.Dispose();$Owner.Capture.ReaderFile.Dispose()
    }
    foreach ($record in $Owner.Records) { $record.Stream.Dispose() }
    foreach ($module in $Owner.Modules) { $module.Stream.Dispose() }
    foreach ($handle in $Owner.Handles) { $handle.Dispose() }
    $Owner.TopologyFile.Dispose(); $Owner.ScriptFile.Dispose(); $Owner.Closed = $true
    [void]$script:HyperVRecoveryOwners.Remove($Owner)
}

function Wait-HyperVRecoveryRefusalCadence { [Threading.Thread]::Sleep(200) }

function Hold-HyperVRecoveryRefusedEntry($Entry) {
    $Entry.Holding = $true
    try {
        if ($null -ne $Entry.Owner) {
            $Entry.Owner.Refused = $true; $Entry.Owner.ErrorRecord = $Entry.ErrorRecord
            if($null -ne $Entry.Owner.PSObject.Properties['Capture'] -and $null -ne $Entry.Owner.Capture){Keep-HyperVRecoveryCaptureFailure $Entry.Owner.Capture $Entry.ErrorRecord}
        }
    } catch { $Entry.DiagnosticError = $_ }
    try {
        [Console]::Error.WriteLine('Hyper-V recovery outcome uncertain; retain original host and permanent holds')
        [Console]::Error.Flush()
    } catch { if ($null -eq $Entry.DiagnosticError) { $Entry.DiagnosticError = $_ } }
    while ($true) {
        # No read, re-open, replay, disposal, return, self-exit or production watchdog.
        try { Wait-HyperVRecoveryRefusalCadence }
        catch { if ($null -eq $Entry.DiagnosticError) { $Entry.DiagnosticError = $_ } }
    }
}

function Invoke-HyperVRecoveryFixedEntry {
    Assert-HyperVRecovery ($null -eq $script:HyperVRecoveryEntry)
    $entry = [pscustomobject]@{ Identity = $null; Owner = $null; ReturnedOwner = $null; ErrorRecord = $null; DiagnosticError = $null; Holding = $false; Succeeded = $false }
    $script:HyperVRecoveryEntry = $entry
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $owner = $null; $outputBytes = 0
    try {
        [Console]::InputEncoding = [Text.UTF8Encoding]::new($false, $true)
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false, $true)
        $owner = Open-HyperVRecoveryDeployment
        $entry.ReturnedOwner = $owner
        Assert-HyperVRecovery ([object]::ReferenceEquals($entry.Owner, $owner))
        while ($true) {
            $line = Read-HyperVRecoveryLine
            $request = Read-HyperVRecoveryRequest $owner $line
            Invoke-HyperVRecoveryRequest $owner $request
            $reply = Get-HyperVRecoveryReply $owner $request $line
            if ($request.operation -ceq 'close') { Close-HyperVRecoveryObservations $owner; $reply.phase = 'closed' }
            $bytes = ConvertTo-HyperVRecoveryBytes $reply; $outputBytes += $bytes.Length + 1
            Assert-HyperVRecovery ($bytes.Length -lt 32768 -and $outputBytes -le 1048576)
            if(@('begin-export','observe-export','export-inventory') -ccontains $request.operation){
                Assert-HyperVRecoveryCaptureReplyBytes $reply $bytes
                [Console]::Out.Write([Text.Encoding]::UTF8.GetString($bytes));[Console]::Out.Write([char]10)
            }else{[Console]::Out.WriteLine([Text.Encoding]::UTF8.GetString($bytes))}
            [Console]::Out.Flush()
            if ($request.operation -ceq 'close') { $entry.Succeeded = $true; return }
        }
    } catch {
        $entry.ErrorRecord = $_ # FIRST actual ErrorRecord before flags/output can fail.
        Hold-HyperVRecoveryRefusedEntry $entry
    }
}

if($Run -and $ExecutionCapture){throw 'Exactly one fixed physical source role required'}
if(($Run -or $ExecutionCapture) -and $MyInvocation.InvocationName -ne '.'){Invoke-HyperVRecoveryFixedEntry}
