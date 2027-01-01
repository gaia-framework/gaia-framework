#Requires -Version 7.4
# The unsigned build runs the application tests. The release job processes only the
# two approved executables and the tagged WiX source, without launching either EXE.
[CmdletBinding(DefaultParameterSetName = 'Build')]
param(
    [Parameter(Mandatory)][string] $Version,
    [Parameter(Mandatory)][string] $OutputDirectory,
    [Parameter(ParameterSetName = 'Build')]
    [Parameter(Mandatory, ParameterSetName = 'Release')][string] $PayloadDirectory,
    [Parameter(Mandatory, ParameterSetName = 'Release')][switch] $Release,
    [Parameter(Mandatory, ParameterSetName = 'Release')][string] $ExpectedPayloadSha256
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This installer requires Windows.' }
$parsed = $null
if (-not [version]::TryParse($Version, [ref]$parsed) -or $parsed.Build -lt 0 -or $parsed.ToString(3) -cne $Version -or
    $parsed.Major -gt 255 -or $parsed.Minor -gt 255 -or $parsed.Build -gt 65535) {
    throw 'Expected a stable MSI version with three numeric components.'
}
if ($Release -and ($env:GITHUB_REPOSITORY -cne 'gaia-framework/gaia-framework' -or
    $env:GITHUB_REF -cne "refs/tags/v$Version" -or $env:GITHUB_SHA -cnotmatch '\A[0-9a-f]{40}\z')) {
    throw 'Signing requires the matching stable Framework tag.'
}
if (Test-Path -LiteralPath $OutputDirectory) { throw 'Choose a new output directory.' }
$app = (Resolve-Path -LiteralPath "$PSScriptRoot/../../../apps/local-agent").Path
$installer = "$app/installers/windows"
$sea = 'gaia-local-agent.exe'
$tray = 'Gaia.Agent.Tray.exe'
$msi = 'GaiaLocalAgent-preview-x64.msi'

function Expand-VerifiedTool([string] $Package, [string] $Number, [string] $Digest) {
    $archive = "$lab/$Package.zip"
    $url = "https://api.nuget.org/v3-flatcontainer/$Package/$Number/$Package.$Number.nupkg"
    Invoke-WebRequest -Uri $url -OutFile $archive -TimeoutSec 90
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -cne $Digest) {
        throw "Unexpected release tool digest for $Package."
    }
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, "$lab/$Package")
}

function Get-FileDigests([string] $Directory, [string[]] $Names) {
    $hashes = [ordered]@{}
    foreach ($name in $Names) {
        $hashes[$name] = (Get-FileHash -LiteralPath "$Directory/$name" -Algorithm SHA256).Hash
    }
    $hashes
}

function Copy-ReviewedPayload {
    $source = Get-Item -LiteralPath $PayloadDirectory
    if ($source -isnot [IO.DirectoryInfo] -or $source.LinkType -or
        @(Get-ChildItem -LiteralPath $source.FullName -Force).Count -ne 2) {
        throw 'Expected a dedicated directory with exactly two unsigned executables.'
    }
    foreach ($name in $sea, $tray) {
        $file = Get-Item -LiteralPath "$PayloadDirectory/$name"
        if ($file -isnot [IO.FileInfo] -or $file.LinkType -or $file.Name -cne $name -or $file.Length -eq 0) {
            throw "Invalid Windows payload file $name."
        }
        [IO.File]::Copy($file.FullName, "$payload/$name")
    }
}

function New-UnsignedPayload {
    $source = Get-Item -LiteralPath "$app/dist/sea/$sea"
    $project = "$app/tray/windows"
    dotnet publish "$project/Gaia.Agent.Tray.csproj" -c Release "-p:Version=$Version" -o "$lab/tray"
    if ($LASTEXITCODE) { throw 'Windows tray build failed.' }
    [IO.File]::Copy($source.FullName, "$payload/$sea")
    [IO.File]::Copy("$lab/tray/$tray", "$payload/$tray")
}

function Test-Tray([string[]] $Arguments) {
    $process = Start-Process -FilePath "$lab/extracted/$tray" -ArgumentList $Arguments -WindowStyle Hidden -PassThru
    if (-not $process.WaitForExit(60000)) {
        $process.Kill($true)
        throw 'Windows tray probe timed out.'
    }
    if ($process.ExitCode) { throw "Windows tray probe failed with code $($process.ExitCode)." }
}

function New-VerifiedInstaller {
    $package = "$payload/$msi"
    & $wix build "$installer/Package.wxs" -arch x64 -d "AgentDirectory=$payload" -d "TrayDirectory=$payload" -d "ProductVersion=$Version" -intermediateFolder "$lab/obj" -o $package
    if ($LASTEXITCODE) { throw 'WiX packaging failed.' }
    & $wix msi decompile $package -x "$lab/extracted" -o "$lab/agent.wxs"
    if ($LASTEXITCODE) { throw 'WiX extraction failed.' }
    [xml] $xml = Get-Content -LiteralPath "$lab/agent.wxs" -Raw
    $check = $xml.SelectSingleNode("//*[local-name()='CustomAction' and @Id='CheckAgent']")
    $scheduled = $xml.SelectSingleNode("//*[local-name()='InstallExecuteSequence']/*[local-name()='Custom' and @Action='CheckAgent']")
    if ($xml.Wix.Package.Version -cne $Version -or $check.ExeCommand -cne "--health-test $Version" -or
        $check.FileRef -cne 'TrayExe' -or $check.Execute -ne 'deferred' -or ($check.Return -and $check.Return -ne 'check') -or
        $scheduled.After -cne 'InstallFiles' -or $scheduled.Condition -cne 'NOT REMOVE AND NOT Installed' -or
        $xml.SelectNodes("//*[local-name()='File']").Count -ne 2) {
        throw 'Windows installer version, health gate or payload mismatch.'
    }
    foreach ($id in 'AgentExe', 'TrayExe') {
        $name = if ($id -eq 'AgentExe') { $sea } else { $tray }
        $entry = $xml.SelectSingleNode("//*[local-name()='File' and @Id='$id']")
        if ($entry.Name -cne $name -or $entry.ParentNode.ParentNode.Id -cne 'INSTALLFOLDER') {
            throw "Unexpected install location for $name."
        }
        $file = "$lab/extracted/File/$id"
        if ((Get-FileHash -LiteralPath $file).Hash -ne (Get-FileHash -LiteralPath "$payload/$name").Hash) {
            throw "The MSI changed the approved $name."
        }
        [IO.File]::Move($file, "$lab/extracted/$name")
    }
}

function Export-Downloads {
    $stem = "gaia-local-agent-v$Version-win-x64"
    $out = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
    [IO.File]::Copy("$payload/$msi", "$out/$stem.msi")
    Compress-Archive -LiteralPath "$payload/$sea" -DestinationPath "$out/$stem.zip"
    $archive = [IO.Compression.ZipFile]::OpenRead("$out/$stem.zip")
    try {
        if ($archive.Entries.Count -ne 1 -or $archive.Entries[0].FullName -cne $sea) {
            throw 'Unexpected Windows ZIP contents.'
        }
        $stream = $archive.Entries[0].Open()
        try {
            if ((Get-FileHash -InputStream $stream).Hash -ne (Get-FileHash -LiteralPath "$payload/$sea").Hash) {
                throw 'Windows ZIP payload mismatch.'
            }
        } finally { $stream.Dispose() }
    } finally { $archive.Dispose() }
}

$lab = [IO.Directory]::CreateTempSubdirectory('gaia-agent-msi-').FullName
$previousTool = $env:SIGNTOOL_PATH
$previousClient = $env:AZURE_SIGNING_DLIB
try {
    $payload = [IO.Directory]::CreateDirectory("$lab/payload").FullName
    if ($Release) { Copy-ReviewedPayload } else { New-UnsignedPayload }
    $manifest = Get-FileDigests $payload @($sea, $tray) | ConvertTo-Json -Compress
    $bytes = [Text.Encoding]::UTF8.GetBytes("v$Version|$env:GITHUB_SHA|$manifest")
    $digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
    if ($Release -and $ExpectedPayloadSha256 -cne $digest) { throw 'Windows payload does not match the tested build.' }

    Expand-VerifiedTool 'wixtoolset.sdk' '5.0.2' 'E0F1F6003BABB38772E5791B0F41705DD324C74DCED9DA5F6E67D20A411867D8'
    $wix = "$lab/wixtoolset.sdk/tools/net472/x64/wix.exe"
    if ($Release) {
        Expand-VerifiedTool 'microsoft.trusted.signing.client' '1.0.95' '3BFCF1E0A3CB42AF1692F0A8ED45C15DE070C2DE86F28A59B2795D904D8A920F'
        $env:AZURE_SIGNING_DLIB = "$lab/microsoft.trusted.signing.client/bin/x64/Azure.CodeSigning.Dlib.dll"
        $sdk = Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots' -Name KitsRoot10
        $env:SIGNTOOL_PATH = (Get-ChildItem -Path "$sdk/bin/10.*/x64/signtool.exe" -File |
            Sort-Object { [version] $_.Directory.Parent.Name } -Descending | Select-Object -First 1).FullName
        $sign = @{ Product = 'Agent'; Directory = $payload; ApprovedManifest = "$lab/approved.json"; Sign = $true }
        Set-Content -LiteralPath $sign.ApprovedManifest -Value $manifest -Encoding utf8NoBOM
        & "$installer/Signing/Invoke-WindowsReleaseSigning.ps1" @sign -Stage Payload
    }
    New-VerifiedInstaller
    if ($Release) {
        Get-FileDigests $payload @($msi) | ConvertTo-Json | Set-Content -LiteralPath $sign.ApprovedManifest -Encoding utf8NoBOM
        & "$installer/Signing/Invoke-WindowsReleaseSigning.ps1" @sign -Stage Installer -Wix $wix
    } else {
        Test-Tray @('--health-test', $Version)
        Test-Tray @('--self-test')
        node "$app/tray/windows/test/restart-smoke.ts" "$lab/extracted/$tray"
        if ($LASTEXITCODE) { throw 'Windows tray restart smoke failed.' }
        if ($PayloadDirectory) {
            $staged = (New-Item -ItemType Directory -Path $PayloadDirectory).FullName
            foreach ($name in $sea, $tray) { [IO.File]::Copy("$payload/$name", "$staged/$name") }
        }
        if ($env:GITHUB_OUTPUT) { Add-Content -LiteralPath $env:GITHUB_OUTPUT -Value "payload_sha256=$digest" }
    }
    Export-Downloads
} finally {
    $env:SIGNTOOL_PATH = $previousTool
    $env:AZURE_SIGNING_DLIB = $previousClient
    if ((Resolve-Path -LiteralPath $lab).Path -eq $lab -and [IO.Path]::GetFileName($lab).StartsWith('gaia-agent-msi-')) {
        Remove-Item -LiteralPath $lab -Recurse -Force
    }
}
