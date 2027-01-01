# Windows Local Agent Preview

The per-user x64 MSI packages the Windows Node single executable (SEA) with a self-contained .NET 10 desktop tray. The Assistant-owned helper is independent. The installer retains the **GAIA Local Agent Preview** product name and upgrade identity. Installation is always a separate user action.

## Framework release downloads

On an installer-enabled stable [Framework release](https://github.com/gaia-framework/gaia-framework/releases), download `gaia-local-agent-vX.Y.Z-win-x64.msi` for the tray or `gaia-local-agent-vX.Y.Z-win-x64.zip` for the standalone executable. Both use the Framework tag version. Verify the release checksum and Windows publisher of the MSI or extracted executable before use.

The [Windows release script](../../../../scripts/release/local-agent/Windows.ps1) builds the tray, verifies the MSI payload and upgrade health check, and runs the tray's loopback tests. To rehearse this on x64 Windows with PowerShell 7.4 or newer, the .NET 10 SDK and Node 24, first build the SEA as described in the [Local Agent README](../../README.md). From the Framework root, run the following with fresh destinations.

```powershell
./scripts/release/local-agent/Test-Windows.ps1
./scripts/release/local-agent/Windows.ps1 -Version 1.20.0 -OutputDirectory "$env:TEMP/gaia-agent-test"
```

These local outputs are unsigned. Use only a build you control. During release, CI transfers the two tested executables to a separate Windows signing job. A digest binds their names and hashes to the version and Git revision. The signing job verifies that digest, signs both executables, packages the MSI from the tagged WiX definition, signs the MSI and verifies all three signatures and timestamps. The ZIP contains the same signed SEA as the MSI. The signer never launches the supplied executables.

Configure the Framework repository's protected `windows-signing` environment for stable tags and the federated Azure identity described below. Supply `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_PROFILE`, `AZURE_SIGNING_PUBLISHER` and `AZURE_SIGNING_RESOURCE_GROUP` as environment variables for Actions. Make sure the regional endpoint matches the approved account. The script locates the Windows SDK SignTool and checks the SHA-256 digests of the downloaded WiX and Microsoft signing tools. Missing signing access or unexpected signatures stop publication. No personal certificate or Azure client secret is needed.

The release downloads support manual installation. An administrator distributing signed update manifests must configure the separate [independent update process](#signing-and-independent-updates).

## Installer layout

The WiX project and [package definition](Package.wxs) live beside this guide.
[Signing](Signing/) contains the release helpers and update manifest generator.
The [release test](test/Test-Release.ps1) exercises the extracted package.
[Lifecycle tests](test/Lifecycle/) use Windows Sandbox, and [signing tests](test/Signing/) use offline fixtures.

To check the installer guards without building, installing or signing a package, run these commands in PowerShell 7.2 or later from `apps/local-agent/installers/windows`.

```powershell
./test/Lifecycle/Test-AgentLifecycleGuards.ps1
./test/Signing/Test-SigningPrivacy.ps1
./test/Signing/Test-ArtifactSigningAccessGuards.ps1
./test/Signing/Test-WindowsReleaseSigningGuards.ps1
```

## Build and test without installing

Install the .NET 10 Windows Desktop runtime and SDK separately on the build machine. Build the SEA as described in [the local agent README](../../README.md). Run the following from `apps/local-agent` in PowerShell with Node 24.

```powershell
dotnet publish tray/windows/Gaia.Agent.Tray.csproj -c Release
$dir = (Resolve-Path tray/windows/bin/Release/net10.0-windows/win-x64/publish).Path
Copy-Item -LiteralPath dist/sea/gaia-local-agent.exe -Destination $dir
$probe = Start-Process -FilePath "$dir/Gaia.Agent.Tray.exe" -ArgumentList '--self-test' -WindowStyle Hidden -PassThru -Wait
if ($probe.ExitCode) { throw "Tray probe failed with $($probe.ExitCode)" }
node tray/windows/test/restart-smoke.ts "$dir/Gaia.Agent.Tray.exe"
if ($LASTEXITCODE) { throw "Restart probe failed" }
dotnet build installers/windows/GaiaAgent.wixproj -c Release -t:Rebuild
./installers/windows/test/Test-Release.ps1
```

The probe exercises a same-user pipe with an explicit process allowlist, rejected operation and version, interrupted peer, grant and revoke. It verifies the child launch policy and the SEA’s failure on missing credentials. The test starts a disposable loopback listener, verifies automatic retries across an outage, and responds with HTTP 401 to exercise the device key prompt state. It never uses an actual device key or an external service. Set GAIA_TEST_GRANT to an isolated single-grant test configuration for the Code-only launch probe. The MSI is under `installers/windows/bin/Release`. WiX reports ICE91 for both files because their destination is always per-user. There is no all-users install mode.

For a two-version rehearsal, build the baseline 0.2.0 and a newer preview in separate output directories. Use matching -p:Version and -p:ProductVersion values as described below. Run the release test with -Package <baseline MSI> -CandidatePackage <newer MSI>. The test compares upgrade and product codes and launches both extracted payloads. It verifies that the compiled removal occurs after InstallInitialize and before InstallFiles and that the health gate is synchronous and scheduled before InstallFinalize. It also rejects an intentionally unsafe test database with removal outside the rollback transaction.

The release test uses PowerShell 7, WiX and the Windows SDK. It signs a temporary MSI copy with an ephemeral code-signing certificate without importing it into a certificate store. It checks publisher rejection, release metadata, install identity, update policy, signature and tamper handling. It launches the extracted files, removes the runtime from a disposable replacement, and exercises the health gate and a simulated restore. It does not register the MSI or simulate an OS boot. Verify actual upgrade, rollback, startup and removal on a clean Windows VM before distribution.

The restart probe uses the framework workspace’s `ws` dependency, a loopback HTTP and WebSocket server, and temporary empty folders. It terminates only its own registered test worker and verifies the restart limit, disconnect during backoff, revoked credentials, permission denial and refusal of a replaced grant. It also checks that a restarted Code worker advertises only the signed workspace action.

## Installed lifecycle in Windows Sandbox

The unsigned rehearsal uses local test packages only. Run the following from `apps/local-agent/installers/windows` in PowerShell 7 after building the Windows SEA. Use a fresh output directory. The tray and MSI version must match for the first two builds. The third package intentionally contains the original tray with a higher MSI version. Its health gate must return 41. Keep that failing fixture out of release directories.

```powershell
$lab = [IO.Directory]::CreateTempSubdirectory('AgentLifecycle-').FullName
foreach ($version in '0.3.0','0.3.1') {
    dotnet publish ../../tray/windows/Gaia.Agent.Tray.csproj -c Release -p:Version=$version -o "$lab\$version\tray"
    if ($LASTEXITCODE) { throw 'Tray publish failed.' }
    dotnet build GaiaAgent.wixproj -t:Rebuild -c Release -p:ProductVersion=$version -p:TrayDirectory="$lab\$version\tray" -p:OutputPath="$lab\$version\msi"
    if ($LASTEXITCODE) { throw 'Package build failed.' }
}
dotnet build GaiaAgent.wixproj -t:Rebuild -c Release -p:ProductVersion=0.3.2 -p:TrayDirectory="$lab\0.3.0\tray" -p:OutputPath="$lab\rollback-fixture\msi"
if ($LASTEXITCODE) { throw 'Fixture build failed.' }
./test/Lifecycle/Test-AgentLifecycleGuards.ps1
$msi = 'msi\GaiaLocalAgent-preview-x64.msi'
./test/Lifecycle/New-AgentLifecycleSandbox.ps1 -Destination $lab -Baseline "$lab\0.3.0\$msi" -Candidate "$lab\0.3.1\$msi" -RollbackFixture "$lab\rollback-fixture\$msi"
```

For the combined test, append `-CodeInput` with the absolute path of the `input` directory prepared by the Windows Code client's `New-LifecycleSandbox.ps1`. This includes its verified candidate MSI and file hashes. The host checks compiled upgrade, rollback and removal rules, extracts each tray and runtime and tests their version and IPC health. These checks require no trusted signing or installation. `test/Lifecycle/Test-AgentLifecycleGuards.ps1` uses synthetic inputs, including mismatched hashes, duplicate products and an invalid rollback payload.

Open the generated `Agent.wsb` on the same Windows Sandbox host. The guest has networking and clipboard sharing disabled. It reads only the designated input directory and exports logs into its own empty results directory. The guest checks registration, shortcut, file hashes and native startup after installation, upgrade, a refused downgrade and failed-upgrade rollback. It verifies synthetic journal, grant and checkout files remain intact. When Code is included, it removes Code while the Agent remains usable, reinstalls Code and removes the Agent while Code remains usable. Finally it removes the remaining test client.

Require `PASS` in `results/result.txt` before closing the guest. The English MSI log must identify both expected failures. A missing guest result leaves installed behavior unverified. The test never pairs a device, uses a real repository, grants startup consent or verifies a sign-in cycle. It does not test Assistant migration or publisher trust.

## Preview controls and limits

Launch the tray as a non-elevated user. A per-user mutex prevents a second preview in the same desktop session. No backend connection starts automatically. For a manually provisioned, dedicated preview device, supply `GAIA_TRAY_ENDPOINT` ending in `/api/v1` and `LOCAL_AGENT_DEVICE_KEY` through a private process environment. Use HTTPS except on loopback. Do not reuse a device concurrently with the Assistant. Choose **Connect device** and check the endpoint. Alternatively enter an endpoint and a dedicated device key in **Connect device**. A server change clears the key. With no grant selected the tray starts only the adjacent SEA, with file read, write, shell and GUI permissions disabled. Disconnect stops that child. Exit closes the tray and leaves any other app-owned helper alone.

The tray shows **Reconnecting** while the service retries network failures with backoff. After a rejected credential, use **Update device key**. A revoked device needs a newly authorized key. The device key remains in memory for the active connection and is passed to the worker through its process environment. The tray releases its reference when the connection ends and never saves the key to disk.

If the helper process exits unexpectedly with a nonzero status after registration, the tray makes at most three restarts per manual connection, waiting 1, 2 and 4 seconds. A successful restart does not reset this budget. Each attempt checks the original executable and the entire approved grant configuration, including the grant revision. A changed executable or configuration requires manual review. The tray never falls back to generic actions. Disconnect or exit cancels a pending restart. A clean exit, failed initial registration, revocation, denied credentials or permanent configuration failure also stops automatic restart. Once the limit is reached, choose **Connect device** and review the settings again.

For a Code device, create a single private grant using GAIA Code and register it with your administrator. Choose **Connect device → Choose grant file** and review the paths, branch and optional check permissions. The tray verifies the adjacent SEA advertises signed worktree support via `--capabilities-json`, uses `--require-code-only` and pins the repository and worktree roots. Generic actions remain unavailable. An incompatible runtime is rejected. This protocol check does not validate the publisher. The pilot expects Git for Windows and, for configured checks, Docker Desktop under Program Files.

To check status from GAIA Code or the Assistant Code page, use **Allow status checks for 5 minutes**. Check the requested executable path and process ID. Enter the tray process ID shown in the menu in the requesting client. Protocol version 1 method 1 returns basic status. Method 3 additionally verifies the device and endpoint digest supplied by an approved client during transfer. Method 4 discovers read-only update checks and method 5 requests one. Both are unavailable on unpinned builds or without an administrator-configured update directory. Neither accepts paths, installer arguments or credentials. Requests within one minute share a check. Review its result in the tray and launch any installation there. It returns an enum with connection status or denial. The server verifies the Windows session, the named pipe client PID and the lifetime of the approved process handle. Closing either client does not stop the other process. Use **Revoke status access** to clear all grants immediately.

## Move a Windows Assistant device

1. Finish any local actions. Stop the bundled helper in Assistant, then open **Settings → Local Agent → Move device to standalone Local Agent**. This checks the signed-in account’s stored device against its server. It requires an enrolled local agent.
2. In the standalone tray, choose **Connect device**. Use the same endpoint, the original device ID and a dedicated key issued for **that device**. Leave optional Code grants off for the transfer. If no matching key is available, stop and arrange one through your administrator. Never paste an Assistant token.
3. Verify the target and connect. A different registered ID ends the connection. A per-device reservation blocks a competing launch. Allow status for Assistant and enter the tray process ID in the dialog. Choose **Verify and switch**. The Assistant checks the same server and device through its account and the local process before disabling its own startup if enabled. A failed check leaves the prior startup path alone.
4. Select **Open tray at sign-in** in the installed tray if desired. This starts the tray disconnected. Supply the key when reconnecting. To return, disconnect the tray first, then use Assistant's original settings.

The bundled Windows helper uses a personal access token in memory, a per-account device ID in settings and the WebSocket runtime. It does not create an MQTT command journal. The switch keeps the ID and existing data in place. There is no token transfer or automatic porting of permissions. This procedure does not migrate custom MQTT stores. The tray and status grant still use manual process ID and image path confirmation. The endpoint/device check does not establish publisher trust.

## Signing and independent updates

The Windows channel is **preview**, x64, protocol 1. See [the shared release contract](../UPDATE.md). Publish the tray with `-p:UpdateKey=<absolute public SPKI DER path>`. Without a verification key update controls are disabled. For versions after 0.2.0 set matching `-p:Version=x.y.z` on tray publish and `-p:ProductVersion=x.y.z` on the MSI rebuild. Sign the SEA and tray with your Windows publisher before packaging, then sign and timestamp the MSI. Use `Signing/New-Update.ps1` with the final trusted MSI, a new output folder, the same public key, the ECDSA signing provider, version, minimum version and expiry. Keep private keys out of the client and build logs. No local script publishes an artifact.

Choose **Check for updates** and select the local release folder's `manifest.json`. The tray checks the detached signature, platform, channel, protocol, monotonic release version, expiry, size, SHA-256, native publisher trust and MSI product identity. It rechecks a private staged copy before asking Windows Installer to install. The account must finish its local work and disconnect first. An update whose security floor excludes the current version requires a managed upgrade. The installer removes the prior version within its transaction. A deferred pre-finalization check validates the tray version, runtime capabilities and current-user IPC. Failure requests Windows Installer rollback. Reopen the tray and reconnect explicitly. No work is replayed. The health check does not certify remote account or backend availability.

Optional administrator policy under `HKLM\SOFTWARE\Policies\GAIA\LocalAgent` uses `UpdateDirectory` (absolute local folder, REG_SZ) for checks on launch and every six hours, `Managed` (DWORD 1) to reserve installation for an administrator, and `StartHour` / `EndHour` (DWORD, local time, default 0–24) for the apply window. Automatic checks only announce availability. No installer runs silently.

## Removing the helper

Finish work, disconnect and revoke the device and grants through GAIA if no longer wanted. Exit the tray and uninstall **GAIA Local Agent Preview** in Installed apps. Removal clears only the tray's own matching startup entry and installed components. It does not revoke server access, delete grant files, modify repositories or remove either client. Shared or remote sessions remain accessible through a client. Never distribute the unsigned developer build.

## Public signing

Public signing is required for Framework release downloads and optional for private rehearsals.

The release operator needs an approved Azure Artifact Signing public trust
certificate profile and the Certificate Profile Signer role on that profile.
Use a dedicated Windows release environment with PowerShell 7, Azure CLI,
the Windows SDK and the matching x64 Microsoft.Trusted.Signing.Client.
Verify the NuGet package and keep its dependencies next to the DLL.

### Public certificate privacy

Use the organization's verified business address for identity validation. Once
the identity is approved, create the Public Trust profile in the same subscription.
Leave **Include street address** and **Include postal code** unchecked and inspect
the certificate subject preview. The validation record can still contain both fields.

[PublicTrustProfile.json](Signing/PublicTrustProfile.json) defines the profile with both
fields disabled. Supply the existing account name, a new profile name and the
approved identity validation ID as deployment parameters. Use the signing
account's resource group and incremental mode. Review the deployment preview
before creating a profile. The template does not create the account, submit
validation, accept legal terms or grant access.

Run `./test/Signing/Test-SigningPrivacy.ps1` offline to check the template and certificate
subject filter. The signing helper checks the leaf certificate by attribute ID
before replacing any file. A rejected signature can still consume quota. Fix the
profile before retrying.

### Check signing access

Use the release identity to check the target before packaging. Profile management,
identity validation and signing are separate operations. Grant the
[Artifact Signing Certificate Profile Signer role](https://learn.microsoft.com/en-us/azure/artifact-signing/tutorial-assign-roles)
at the intended profile only. A temporary grant can be removed after a manual
release. A subsequent build needs access again. Verification of a signed MSI
does not require this role.

```powershell
$access = @{
    Tenant = $env:AZURE_TENANT_ID
    Subscription = $env:AZURE_SUBSCRIPTION_ID
    ResourceGroup = $env:AZURE_SIGNING_RESOURCE_GROUP
    Endpoint = $env:AZURE_SIGNING_ENDPOINT
    Account = $env:AZURE_SIGNING_ACCOUNT
    Profile = $env:AZURE_SIGNING_PROFILE
}
./Signing/Test-ArtifactSigningAccess.ps1 @access -RequireReady
```

This reads the selected Azure CLI identity's effective permissions and the
account and profile metadata. It requires management read access to those
resources. It checks the regional endpoint, active Public Trust profile,
address exclusions and signing data action. It does not switch subscriptions,
grant roles, submit a file or consume signatures. Omit `-RequireReady` to
inspect a missing or conditional grant. Review indeterminate results with the
profile administrator. Even a passing check needs verification of the signed
output. Run `./test/Signing/Test-ArtifactSigningAccessGuards.ps1` and `./test/Signing/Test-WindowsReleaseSigningGuards.ps1` for offline regression tests.

### Automated and manual signing

Use `Signing/Invoke-WindowsReleaseSigning.ps1` for a batch. Keep the signing workspace
separate from the build and run only reviewed signing scripts. The script
does not build, publish or install software. It uses the CLI login and the
environment variables in the examples above and below. Never source those
variables or a signing command from an untrusted artifact.

For automation, set `AZURE_CLIENT_ID` to the dedicated release identity's
application ID. Authenticate to Azure CLI as that service principal on a
dedicated worker. The active login and the selected subscription must agree.
A user's existing login is rejected. Give the release identity the profile
signer role only. It cannot read the parent account. Verify the regional
endpoint once using an administrator's manual preflight and pin it in the
protected release configuration. The automated check reports that endpoint
as configured, with no claim that it read the parent account.

For GitHub Actions, use [Azure login with OIDC](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure-openid-connect).
Before authorizing federation, protect the release environment with required
review and deployment branch restrictions. Pin the exact
[repository subject](https://docs.github.com/en/actions/reference/security/oidc)
including immutable IDs if enabled and the protected environment. Avoid
granting a build or pull request job signing access. An Azure role assignment
alone does not enable a GitHub runner to authenticate.

Use a fresh staging folder for each stage and a separately approved JSON
object mapping exact filenames to their unsigned SHA-256 digests. For Code,
stage the four first-party files listed below. For Agent, stage
`gaia-local-agent.exe` and `Gaia.Agent.Tray.exe` together. Do not generate
the approval manifest from the files on the signing worker.

```powershell
$batch = @{
    Product = 'Code'
    Stage = 'Payload'
    Directory = $stagedFiles
    ApprovedManifest = $reviewedPayloadHashes
}
./Signing/Invoke-WindowsReleaseSigning.ps1 @batch
# After approval, run the same command with -Sign.
```

An interactive operator can add `-Manual` for their own CLI login outside CI.
Both modes default to checking only. With `-Sign`, each successful signature
replaces one file in the staging folder. If a later file fails, retain receipts
and start again from clean inputs after review. Never ship a partial batch.

Return the signed payloads to their packaging locations and run WiX. Review
the resulting MSI and supply a separate, one-entry manifest for
`GaiaCode-preview-x64.msi` or `GaiaLocalAgent-preview-x64.msi`.
Repeat with `-Stage Installer` and the matching product. The signed installer
check requires WiX 5.0.2. Verify the extracted hashes against the signed payload
receipts before distribution.

### Sign and verify release files

Use `Signing/Invoke-ArtifactSigning.ps1` on one **unsigned first-party** binary at a
time, after all executable modifications and before packaging. Use it again
on the completed MSI. Never overwrite vendor signatures. In PowerShell, with
the release parameters supplied by your own environment, run

```powershell
$options = @{
    SignTool = $env:SIGNTOOL_PATH
    Dlib = $env:AZURE_SIGNING_DLIB
    Tenant = $env:AZURE_TENANT_ID
    Subscription = $env:AZURE_SUBSCRIPTION_ID
    Endpoint = $env:AZURE_SIGNING_ENDPOINT
    Account = $env:AZURE_SIGNING_ACCOUNT
    Profile = $env:AZURE_SIGNING_PROFILE
    Publisher = $env:AZURE_SIGNING_PUBLISHER
}
./Signing/Invoke-ArtifactSigning.ps1 @options -File $artifact
```

This preflight checks the input, Microsoft tools and requested CLI subscription.
It does not contact the profile or sign. For an approved release, verify the
active Azure CLI identity and select the same tenant and subscription. Repeat
with `-Sign` for a billable signature. The script signs a temporary copy and
checks the timestamp, trust chain and exact publisher simple name before replacing
the input. Record the final SHA-256 before update metadata or distribution.
Do not store credentials in release artifacts or source control.

### Check the finished packages

Sign the final Local Agent and tray executables before running WiX. For Code,
sign GaiaCode.exe, GaiaCode.dll, GaiaCode.Shared.dll and Gaia.Sdk.dll before
packaging. Leave vendor files alone. After the build and MSI normalization,
sign the two installers and inspect their embedded payloads on Windows.

```powershell
$publisher = $env:AZURE_SIGNING_PUBLISHER
./Signing/Test-SignedInstaller.ps1 -Product Agent -Package $agentMsi -Publisher $publisher
./Signing/Test-SignedInstaller.ps1 -Product Code -Package $codeMsi -Publisher $publisher
```

The check uses WiX 5.0.2 by default. It verifies trust, timestamp, exact
publisher and certificate privacy on a private copy of each MSI and its
required first-party files. It prints SHA-256 receipts without installing
or using the signing service. Keep receipts with the tested builds.
Repeat for both versions before the Sandbox rehearsal. Leave the intentionally
broken rollback MSI unsigned and keep it out of distribution. Use the signed
publish directories when checking extracted file hashes. An Authenticode
signature does not replace the separate signed update manifest.
