BeforeAll {
 . (Join-Path $PSScriptRoot 'Protect-HyperVRecoveryDeployment.ps1')
}
Describe 'Current cold host library closed data boundaries' -Skip:($env:OS -cne 'Windows_NT') {
 It 'accepts only exact field names, canonical UUID/digest and local non-ADS paths' {
  Assert-HyperVRecoveryFields ([pscustomobject]@{version=1;name='x'}) @('version','name')
  {Assert-HyperVRecoveryFields ([pscustomobject]@{Version=1;name='x'}) @('version','name')}|Should -Throw
  {Assert-HyperVRecoveryFields ([pscustomobject]@{version=1;name='x';extra=1}) @('version','name')}|Should -Throw
  Assert-HyperVRecoveryUuid '11111111-1111-4111-8111-111111111111'
  Assert-HyperVRecoveryDigest ('a'*64)
  {Assert-HyperVRecoveryUuid 'not-an-enrollment'}|Should -Throw
  {Assert-HyperVRecoveryDigest ('A'*64)}|Should -Throw
  Assert-HyperVRecoveryLocalPath 'C:\ProgramData\GAIA\Recovery\input.json'
  foreach($bad in @('\\host\share\input','C:relative','C:\x\..\other','C:\x\file:stream','C:\x\NUL.txt','C:\x\tail.')){
   {Assert-HyperVRecoveryLocalPath $bad}|Should -Throw
  }
 }
 It 'does not accept a DTO as an actual VM/CIM observation' {
  {Get-HyperVRecoveryCurrentSettings ([pscustomobject]@{Id=[Guid]::NewGuid();Name='not-an-actual-VM'})}|Should -Throw
 }
 It 'refuses conflicting source roles before opening the installed recovery owner' {
  {& (Join-Path $PSScriptRoot 'Protect-HyperVRecoveryDeployment.ps1') -Run -ExecutionCapture} |
   Should -Throw -ExpectedMessage 'Exactly one fixed physical source role required'
 }
}
Describe 'Actual original Windows directory and DACL boundary' -Skip:($env:OS -cne 'Windows_NT') {
 It 'holds the same real directory, rejects foreign ACL/replacement and closes its original handle once' {
  $path=Join-Path ([IO.Path]::GetTempPath()) ('gaia-cold-parent-'+[Guid]::NewGuid().ToString('D'))
  [void][IO.Directory]::CreateDirectory($path)
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $security=[Security.AccessControl.DirectorySecurity]::new();$security.SetAccessRuleProtection($true,$false)
  $security.SetOwner([Security.Principal.SecurityIdentifier]::new($sid))
  foreach($allowed in @($sid,'S-1-5-18','S-1-5-32-544')){
   $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($allowed),
    [Security.AccessControl.FileSystemRights]::FullControl,
    [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit',[Security.AccessControl.PropagationFlags]::None,
    [Security.AccessControl.AccessControlType]::Allow))
  }
  [IO.Directory]::SetAccessControl($path,$security)
  Initialize-HyperVRestoreParentNative
  $native=[GaiaHyperVRestoreDirectory]::new();$closed=$false
  try{
   $native.Open($path);$before=$native.Read();$acl=Get-HyperVRestoreParentAcl $path $sid
   $native.CurrentPath().Substring(4)|Should -BeExactly $path
   {Move-Item -LiteralPath $path -Destination ($path+'-replacement') -ErrorAction Stop}|Should -Throw
   $after=$native.Read();$after.Volume|Should -Be $before.Volume;$after.FileHigh|Should -Be $before.FileHigh;$after.FileLow|Should -Be $before.FileLow
   (Get-HyperVRestoreParentAcl $path $sid)|Should -BeExactly $acl
   $changed=Get-Acl -LiteralPath $path
   $changed.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-1-0'),
    [Security.AccessControl.FileSystemRights]::Write,[Security.AccessControl.AccessControlType]::Allow))
   [IO.Directory]::SetAccessControl($path,$changed)
   {Get-HyperVRestoreParentAcl $path $sid}|Should -Throw
  }finally{
   if($native.Returned -and -not $native.CloseEntered){$native.CloseOriginal();$closed=$native.CloseReturned -and $native.CloseSucceeded}
  }
  $closed|Should -BeTrue
  { $native.Read() }|Should -Throw
  { $native.CloseOriginal() }|Should -Throw
  # Deliberately retain the disposable directory and observed ACL after failure/success.
 }
}
