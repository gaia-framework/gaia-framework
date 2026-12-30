# PowerShell 7, Windows SDK and WiX. No elevation, certificate store, MSI registration or startup changes.
[CmdletBinding()]
param(
    [string]$Package = "$PSScriptRoot\..\bin\Release\GaiaLocalAgent-preview-x64.msi",
    [string]$CandidatePackage,
    [string]$SignTool = (Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin\*\x64\signtool.exe' | Sort-Object FullName -Descending | Select-Object -First 1).FullName,
    [string]$Wix = "$HOME\.nuget\packages\wixtoolset.sdk\5.0.2\tools\net472\x64\wix.exe"
)
$ErrorActionPreference = 'Stop'
$root = [IO.Directory]::CreateTempSubdirectory('GAIA-Agent-QA-').FullName
function Test-UnsafeSequence([string]$Source) {
    # Mutate only a disposable package database. No installation or product registration.
    $unsafe = "$root\unsafe.msi"
    Copy-Item -LiteralPath $Source -Destination $unsafe
    $db = (New-Object -ComObject WindowsInstaller.Installer).OpenDatabase($unsafe, 1)
    try {
        $view = $db.OpenView("UPDATE InstallExecuteSequence SET Sequence=1401 WHERE Action='RemoveExistingProducts'")
        $view.Execute()
        $view.Close()
        $db.Commit()
    } finally {
        if ($null -ne $view) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($view) }
        [void][Runtime.InteropServices.Marshal]::ReleaseComObject($db)
    }
    dotnet run --project "$PSScriptRoot\..\..\..\updater\windows\tests\Verify.csproj" --no-build -- --reject-sequence $unsafe
    if ($LASTEXITCODE) { throw 'Unsafe installer was accepted.' }
}
function Invoke-HealthTest([string]$Path,[int]$Expected,[string]$Version='0.2.0') {
    $process = Start-Process -FilePath "$Path\Gaia.Agent.Tray.exe" -ArgumentList '--health-test',$Version -WindowStyle Hidden -PassThru
    if (-not $process.WaitForExit(15000)) { $process.Kill(); throw 'Health probe timed out.' }
    if ($process.ExitCode -ne $Expected) { throw "Probe returned $($process.ExitCode), expected $Expected" }
}
try {
    $msi = "$root\agent.msi"
    Copy-Item -LiteralPath $Package -Destination $msi
    $packages = @($msi)
    if ($CandidatePackage) {
        $candidate = "$root\candidate.msi"
        Copy-Item -LiteralPath $CandidatePackage -Destination $candidate
        $packages += $candidate
    }
    $key = [Security.Cryptography.RSA]::Create(2048)
    $request = [Security.Cryptography.X509Certificates.CertificateRequest]::new(
        'CN=GAIA disposable smoke only', $key, [Security.Cryptography.HashAlgorithmName]::SHA256,
        [Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $usage = [Security.Cryptography.OidCollection]::new()
    [void]$usage.Add([Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.3'))
    $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($usage,$true))
    $cert = $request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-1), [DateTimeOffset]::UtcNow.AddHours(1))
    try {
        [IO.File]::WriteAllBytes("$root\throwaway.pfx", $cert.Export([Security.Cryptography.X509Certificates.X509ContentType]::Pfx))
        & $SignTool sign /f "$root\throwaway.pfx" /fd SHA256 @packages
        if ($LASTEXITCODE) { throw 'Could not sign the disposable MSI.' }
        Remove-Item -LiteralPath "$root\throwaway.pfx"
        foreach ($file in $packages) {
            if ((Get-AuthenticodeSignature -LiteralPath $file).SignerCertificate.Thumbprint -ne $cert.Thumbprint) { throw 'Unexpected test signer.' }
        }
    } finally { $cert.Dispose(); $key.Dispose() }
    dotnet run --project "$PSScriptRoot\..\..\..\updater\windows\tests\Verify.csproj" -p:NuGetAudit=false -- $msi
    if ($LASTEXITCODE) { throw 'Release verification failed.' }
    Test-UnsafeSequence $msi
    & $Wix msi decompile $msi -x "$root\extract" -o "$root\agent.wxs"
    if ($LASTEXITCODE) { throw 'MSI decompile failed.' }
    [xml]$xml = Get-Content -LiteralPath "$root\agent.wxs" -Raw
    $action = $xml.SelectSingleNode("//*[local-name()='CustomAction' and @Id='CheckAgent']")
    if ($action.Execute -ne 'deferred' -or $action.ExeCommand -ne '--health-test 0.2.0' -or $action.Return -eq 'ignore') {
        throw 'Missing transactional health gate.'
    }
    $current = [IO.Directory]::CreateDirectory("$root\current").FullName
    Copy-Item -LiteralPath "$root\extract\File\TrayExe" -Destination "$current\Gaia.Agent.Tray.exe"
    Copy-Item -LiteralPath "$root\extract\File\AgentExe" -Destination "$current\gaia-local-agent.exe"
    Invoke-HealthTest $current 0
    # Simulate an OS transaction by retaining the known-good payload. Test no repository or journal deletion.
    [IO.File]::WriteAllText("$root\journal.json", '{"test":"retained"}')
    $journal = (Get-FileHash -LiteralPath "$root\journal.json").Hash
    [IO.Directory]::Move($current, "$root\known-good")
    [void][IO.Directory]::CreateDirectory($current)
    if ($CandidatePackage) {
        & $Wix msi decompile $candidate -x "$root\next" -o "$root\next.wxs"
        if ($LASTEXITCODE) { throw 'Could not extract candidate package.' }
        [xml]$next = Get-Content -LiteralPath "$root\next.wxs" -Raw
        $version = $next.Wix.Package.Version
        if ([version]$version -le [version]$xml.Wix.Package.Version -or
            $next.Wix.Package.UpgradeCode -ne $xml.Wix.Package.UpgradeCode -or
            $next.Wix.Package.ProductCode -eq $xml.Wix.Package.ProductCode) { throw 'Invalid major upgrade identity.' }
        dotnet run --project "$PSScriptRoot\..\..\..\updater\windows\tests\Verify.csproj" --no-build -- $candidate $version
        if ($LASTEXITCODE) { throw 'Candidate release verification failed.' }
        Copy-Item -LiteralPath "$root\next\File\TrayExe" -Destination "$current\Gaia.Agent.Tray.exe"
        Copy-Item -LiteralPath "$root\next\File\AgentExe" -Destination "$current\gaia-local-agent.exe"
        Invoke-HealthTest $current 0 $version
        Invoke-HealthTest $current 41
        [IO.File]::Move("$current\gaia-local-agent.exe", "$root\removed-for-test.exe")
        Invoke-HealthTest $current 44 $version
        Write-Output "PASS verified upgrade identity, compiled MSI rollback sequencing, $version payload, stale-version and missing-runtime rejection."
    } else {
        Copy-Item -LiteralPath "$root\extract\File\TrayExe" -Destination "$current\Gaia.Agent.Tray.exe"
        Invoke-HealthTest $current 44
    }
    [IO.Directory]::Move($current, "$root\rejected")
    [IO.Directory]::Move("$root\known-good", $current)
    Invoke-HealthTest $current 0
    if ((Get-FileHash -LiteralPath "$root\journal.json").Hash -ne $journal) { throw 'Journal was altered.' }
    $self = Start-Process -FilePath "$current\Gaia.Agent.Tray.exe" -ArgumentList '--self-test' -WindowStyle Hidden -PassThru
    if (-not $self.WaitForExit(65000)) { $self.Kill(); throw 'Local status probe timed out.' }
    if ($self.ExitCode) { throw "Local status probe failed ($($self.ExitCode))." }
    Write-Output 'PASS same-user IPC, release check capability, authorization, coalescing and revocation.'
    node "$PSScriptRoot\..\..\..\tray\windows\test\restart-smoke.ts" "$current\Gaia.Agent.Tray.exe"
    if ($LASTEXITCODE) { throw 'Supervisor smoke failed.' }
    Write-Output 'PASS isolated signed MSI payload, missing-runtime failure, simulated rollback, retained journal and restored tray.'
} finally {
    if ((Resolve-Path -LiteralPath $root).Path -eq $root -and [IO.Path]::GetFileName($root).StartsWith('GAIA-Agent-QA-')) {
        Remove-Item -LiteralPath $root -Recurse -Force
    }
}
