# GAIA Local Agent on macOS

For macOS 14 or newer. The menu app launches the Framework
single executable. It is independent of the Assistant and GAIA Code applications.
The installer contains no scripts that start a service, collect credentials or
modify login settings.

## Install a stable release

Choose the [Framework release](https://github.com/gaia-framework/gaia-framework/releases)
that matches the server. Download `gaia-local-agent-vX.Y.Z-macos-arm64.pkg` for
Apple silicon or `gaia-local-agent-vX.Y.Z-macos-x64.pkg` for Intel. Check the
published checksum and run the following commands, substituting the downloaded
filename. Confirm the expected Developer ID Installer and an accepted Gatekeeper
assessment before opening the package in Installer.

```sh
pkgutil --check-signature gaia-local-agent-vX.Y.Z-macos-arm64.pkg
spctl --assess --type install --verbose=2 gaia-local-agent-vX.Y.Z-macos-arm64.pkg
```

Open **GAIA Local Agent** in Applications to connect the computer. The release
download has no built-in update feed. To update, disconnect the agent, quit it,
and install the next signed package. Use only signed releases for distribution.

## Build and verify without installing

Run these commands from `apps/local-agent` on a Mac with Xcode. Build the SEA
from this checkout first, as described in the app README. The selected host
architecture must match the executable. Use a new output path for each build.

```sh
bash installers/macos/package.sh dist/sea/gaia-local-agent 1.0.0 /tmp/Agent.pkg
pkgutil --expand-full /tmp/Agent.pkg /tmp/Agent-inspection
codesign --verify --deep --strict "/tmp/Agent-inspection/Payload/GAIA Local Agent.app"
xcrun swiftc -swift-version 6 -target "$(uname -m)-apple-macos14.0" \
  tray/macos/IPC/AgentIPC.swift tray/macos/Connection/CodeGrant.swift tray/macos/Connection/FolderGrant.swift \
  tray/macos/Connection/Reconnect.swift \
  tray/macos/test/AgentTests.swift -o /tmp/AgentTests
codesign -f -s - --identifier org.gaiaframework.LocalAgentProbe /tmp/AgentTests
/tmp/AgentTests
```

Local builds use ad hoc app signatures. The package is unsigned. Tests use
anonymous XPC endpoints with synthetic peer identities and exercise protocol
negotiation, a mismatched user, an untrusted client and an untrusted service.
Temporary connection tests use an in-memory vault. Validate actual Keychain
access on a signed build separately.
They do not register login items or use any personal credentials.

The optional `--release` argument requires Developer ID Application and
Installer identities in `GAIA_APP_IDENTITY` and `GAIA_INSTALLER_IDENTITY`, and
an existing Keychain profile in `GAIA_NOTARY_PROFILE`. This signs the binaries,
submits the package to Apple, staples the result and checks Gatekeeper. Use
only in an approved release. The runtime alone receives the JIT entitlement.
No release credentials are required for local inspection.

## Automated packaging

Run these commands at the Framework root to test the signing guards and build
an unsigned package after building the native SEA. Use an empty output folder.

```sh
bash apps/local-agent/installers/macos/test/test-release.sh
bash scripts/release/local-agent/macos.sh 1.20.0 /tmp/gaia-agent-rehearsal
```

The rehearsal extracts the package and checks identifiers, version, install
destination, architecture, ad hoc signatures and the helper's Code capabilities.
It does not install the app. The signing guards use disposable fixtures.

The **Local Agent installers** workflow builds and rehearses a package on each
native architecture. The protected `macos-signing` environment uses these two
variables for either signing method. Both certificates must belong to the same
developer and team. No Code app provisioning profile is required.

| Variable | Value |
| --- | --- |
| `GAIA_TEAM_ID` | Ten-character Apple developer team ID |
| `GAIA_INSTALLER_IDENTITY` | Full `Developer ID Installer: Name (TEAMID)` certificate name |

### Sign with an existing Mac Keychain

Set the GitHub environment variable `GAIA_MACOS_SIGNING_MODE` to `keychain`.
Keep the Developer ID Application and Installer identities in the release
Mac's login Keychain, together with an existing `notarytool` profile. On that
Mac, set the two identity variables above and set `GAIA_NOTARY_PROFILE` to the
profile name. No private key or profile needs to be exported.

Use a clean checkout of the exact stable tag on `origin/main`, with Xcode
selected and GitHub CLI authenticated for release access. Approve the
`macos-signing` environment. While the signing jobs wait, substitute the tag,
full commit SHA and **Local Agent installers** workflow run ID below.

```sh
bash scripts/release/local-agent/keychain-stage.sh sign vX.Y.Z FULL_SHA RUN_ID
```

For a separate release Mac, set `GAIA_KEYCHAIN_BRIDGE` on the operator's
workstation to an absolute path to a trusted executable. It receives
`VERSION ARCH UNSIGNED.pkg SIGNED.pkg` and must return the verified package
at the output path. Keep the identity and profile settings on the signing Mac.

One Mac can sign both architectures. The script downloads the tested packages
from that run. It extracts the existing app, signs the helper and app, rebuilds
only the installer, and submits it to Apple for notarization. It uploads the
stapled packages to a temporary unpublished draft. The hosted jobs independently
verify the installer and app identities, team, hardened runtime, entitlements,
architecture, package metadata, payload, stapled ticket and Gatekeeper result.
Neither signing nor verification launches the downloaded code.

The build and release Macs can use different macOS versions. Both ad hoc and
Developer ID signing use `codesign --pagesize 4096` for the helper and app.
Relying on the host default can change the size of the Mach-O `__LINKEDIT`
segment in a large executable even after its signature is removed. macOS
versions can also reserve different amounts of space for signatures. After
checking the original signatures and entitlements, the verifier gives temporary
copies identical ad hoc signing settings on the same Mac. It removes those
signatures and compares every remaining byte of each executable.

To exercise the same packaging and comparison locally without credentials, use
the ad hoc package from the earlier rehearsal. Use `x64` for an Intel package.

```sh
bash scripts/release/local-agent/keychain.sh rehearse 1.20.0 arm64 \
  /tmp/gaia-agent-rehearsal/gaia-local-agent-v1.20.0-macos-arm64.pkg
```

### Sign on GitHub-hosted Macs

For hosted signing, leave `GAIA_MACOS_SIGNING_MODE` unset. The signing job runs
`macos.sh` with `--release` on a matching stable Framework tag. The build job
provides the tested executable and its SHA-256 in `GAIA_EXPECTED_SEA_SHA256`.
Configure the following environment secrets in the same format as GAIA Code Apple.

| Input | Type | Value |
| --- | --- | --- |
| `GAIA_MACOS_CERTIFICATES` | Secret | Base64 PKCS#12 containing matching Developer ID Application and Installer identities, private keys and required intermediates |
| `GAIA_MACOS_PASSWORD` | Secret | Password for the PKCS#12 bundle |
| `GAIA_NOTARY_KEY` | Secret | Base64 App Store Connect API team private key (`.p8`) |
| `GAIA_NOTARY_KEY_ID` | Secret | API key ID |
| `GAIA_NOTARY_ISSUER` | Secret | API issuer UUID |

Signing uses a temporary keychain. The script derives the Application identity
from the Installer name and team, verifies the executable digest, signs the
helper, app and package, waits for Apple to accept notarization, staples and
validates the ticket, and verifies the extracted signatures. Only then does
the package enter the output directory. Never publish the rehearsal package.

## Rehearse payload replacement without installing

Build two increasing versions in separate files, then run the following as an ordinary user from the app directory.

```sh
bash installers/macos/test/test-payloads.sh /tmp/Agent-0.2.0.pkg /tmp/Agent-0.2.1.pkg
```

The test creates a temporary APFS sparse image, verifies each expanded app and embedded runtime, checks the replacement, forces a version mismatch, restores the baseline and removes the app from its test location. Independent state and sibling data must survive. Cleanup retries a busy image for up to 15 seconds of backoff. If it cannot confirm the volume is detached, the rehearsal fails and keeps the scratch directory. This does not register a package receipt, install a service, enable automatic rollback or verify Gatekeeper trust. Separately qualify the real Installer on a clean disposable Mac with the release identities.

## User control

Open **GAIA Local Agent** directly to start the menu. One host runs per
signed-in user. **Connect read-only repository** asks you to choose a local
Git root, enter an HTTPS API endpoint ending in `/api/v1` and provide an
existing device key for that deployment. Confirm the resolved path and server.
Only select a repository whose entire contents may be read, including hidden
and untracked files. Read-only connections disable terminal, GUI and write access.
Connections are temporary by default. Disconnecting interrupts access.
It does not revoke the server-side device enrollment.

## Reconnect on open

The service retries temporary transport errors while it runs. A failed
device key or revoked grant requires attention. Check the server and
enrollment before retrying. No prompt, shell input or approval is replayed.

On a signed build, select **Save in Keychain and reconnect on open**
to remember one device connection after registration. This is separate
from **Enable at login**, which controls only whether the menu starts.
The key is kept in a nonsynchronizing, device-only Keychain item and
requires an unlocked Mac. If Keychain is unavailable, the grant is
revoked or reissued, or a folder has been replaced, automatic connection
pauses. Choose **Resume saved connection** to recheck or **Forget saved
connection** before pairing again. **Disconnect and forget** disables
reconnect and removes the saved credential. If Keychain removal fails,
unlock it and retry removal. Quitting alone retains the saved credential.

## If the Code helper crashes

For an opted-in Code connection that already registered, the menu may
restart the helper after an unexpected crash signal. It waits 2, 8 and
30 seconds for up to three attempts per connection. Successful automatic
registrations do not reset that limit. Use **Cancel restart** to pause,
then **Resume saved connection** once you have checked the host.

Before each restart the menu verifies the signed package and bundled
helper, checks the same Keychain profile and device ID, and revalidates
the exact grant, repository, Git directory and worktree parent. Missing,
revoked or reissued grants require review. Read-only and temporary
connections, manual stops, normal exits, startup errors and permanent
authentication failures do not trigger crash recovery. An interrupted
task still requires a separate decision in GAIA Code.

GAIA Code can query the agent’s version and last lifecycle
state or request a check for a new release over XPC. Both endpoints require the
same OS user, trusted Apple signing chain, matching team and expected signed
bundle identifier. No file, command or token operations are exported. Manual
and ad hoc launches remain available without the XPC service.

## Code worktree grants

1. With the agent disconnected, select **Grant Code repository**. Choose a
   trusted Git root, then a separate private folder for worktrees. Enter a
   lowercase grant name and an existing local branch. An optional fixed check
   requires a pre-pulled Docker image pinned by SHA-256. Leave both fields
   empty to disable commands. Never put credentials in these fields.
2. Review the resolved paths and branch before confirming. The menu invokes
   its packaged CLI directly. Each grant has a private configuration under
   `~/Library/Application Support/org.gaiaframework.LocalAgent/Code/<name>/grants.json`.
   Keep this directory and its signing keys private.
3. Follow the [Local Agent linking steps](../../../../docs/docs/using-gaia/gaia-code/server.md#work-on-a-repository-through-a-paired-local-agent)
   with that configuration. Link the approved owner and registered device
   on the trusted host. The preview requires a trusted local Git installation
   and a trusted repository. Grant creation alone does not start a connection.
4. Choose the grant in the menu, select **Connect for Code**, and review
   the server and access again. Only signed Code actions are registered.
   Worktree edits and approved Git changes are possible. Unrestricted shell
   and desktop control remain unavailable.
5. Disconnect and select **Revoke grant** to reject future operations.
   Remove the matching backend target separately. Worktrees, signatures
   and audit records remain on disk. Re-authorizing requires a new link.

For a disposable end-to-end smoke test, pass the absolute path of a locally
built CLI and a throwaway Git repository with a `develop` commit to
`/tmp/AgentTests`. It copies the disposable repository into two temporary
checkouts, exercises folder discovery and revocation, and verifies that
the independent grant is unchanged. Use a small repository without secrets.

## Grant several repositories on a Mac

1. Disconnect, choose **Grant Code folder**, then select a dedicated
   parent folder containing trusted repositories. Select a private
   worktree folder outside that tree, accessible only to your account.
2. Review the resolved paths and branches. Only repositories marked
   **available** are added. Cancel if the list includes anything you
   don't want to authorize. If the list changes, review it again.
3. Choose **Show linking instructions** from the folder menu for the
   exact `AGENT_CONFIG` and `FOLDER` paths. From the trusted Framework
   checkout, preview the link using your server configuration, a short
   lowercase group identifier, the owner ID, the enrolled device ID and
   a display name. The administrator must have local access to the
   configuration and grant files. Keep files and private keys off chat.

   ```sh
   node apps/code-frontend/tools/repository.ts link-folder \
     "$CONFIG" "$GROUP" "$AGENT_CONFIG" "$FOLDER" "$OWNER_ID" "$DEVICE_ID" "$LABEL"
   ```

   Review each target, then repeat with `--apply`.
4. Choose **Connect for Code** from the folder menu. Review the server,
   repositories and worktrees. Access lasts for this connection. The
   menu never grants the entire parent or saves folder credentials in
   Keychain. The folder workflow leaves commands, debugger, desktop
   control and GitHub export disabled. Use a separate individual grant
   if a repository needs a pinned check or GitHub publication.
5. For new clones, choose **Review new repositories** and repeat the link.
   To remove access, disconnect and choose **Revoke folder grants**.
   Run the same command with `unlink-folder` instead of `link-folder`
   and review the preview before applying. Standalone grants are separate.

## Adopt a command-line grant

Stop the CLI and its startup mechanism first. In the disconnected menu, select
**Adopt existing Code grant**. Select a private folder that contains a single
CLI-created grants.json with a lowercase handle. Confirm the repository,
worktree folder, branch and optional fixed command. Connect separately.

The menu registers a private reference and fingerprint under the handle. It
keeps the original configuration, signing key, worktrees, operation lease,
audit log and nonce journal in place. It never copies an enrollment, resets a
journal, enables startup or saves a credential during adoption. A conflicting
name, active grant lease, replaced key or reissued configuration fails closed.
Revoking an adopted grant affects the CLI as well. Keep the original folder
private. If it moves, a new registration is needed. This does not import
another app’s device enrollment or disable administrator-managed services.

## Independent updates

Use the [shared release format](../UPDATE.md). For a self-updating package,
provide all three build inputs before signing the agent app.

| Variable | Value |
| --- | --- |
| GAIA_UPDATE_KEY | Path to the trusted public P-256 key in SPKI DER form |
| GAIA_UPDATE_URL | Fixed HTTPS directory for the channel and Mac architecture |
| GAIA_UPDATE_CHANNEL | stable or preview |

The build embeds the public key in the signed app. Keep the private release
key off the build host. Upload only a finalized, signed and stapled agent.pkg
and its signed metadata when authorized. A managed installation omits all
three inputs and uses its OS management channel exclusively. An ad hoc build
cannot opt into a feed even if built with these inputs.

Select **Check for updates** or enable **Check daily**. A signed paired desktop
app can also ask the menu to check. Concurrent checks coalesce and background
requests are throttled to one per five minutes. They cannot install software.
The menu requires idle, disconnected operation and explicit confirmation.
Stop work in other accounts before continuing. The menu rechecks the manifest,
rejects redirects, verifies the size (up to 512 MiB), SHA-256, matching
Developer ID Installer team and Gatekeeper assessment, then opens Apple
Installer. The user approves installation there. Worktrees and private state
stay outside the package. Updates do not change reconnect preferences.

### Managed Mac policies

The menu honors forced preferences in the `org.gaiaframework.LocalAgent`
domain. An ordinary preference cannot enable or change a policy.

| Preference | Value | Effect |
| --- | --- | --- |
| GAIAExternalUpdates | Boolean true | Leave checks and installation to the administrator. |
| GAIAMinimumVersion | Three-part version, e.g. 1.0.2 | Require this version before making a grant or starting a new connection. |
| GAIAPinnedVersion | Three-part version | Offer installation of only that exact release. |
| GAIAMaintenanceWindow | Local HH:mm-HH:mm, e.g. 22:00-01:00 | Allow handoff to Installer from the start minute until the end minute, excluding the end. |

After a maintenance window opens, choose **Check for updates** again. The menu
rechecks policy after consent, before download and before opening Installer.
Only the OS decides when installation completes. For managed rollouts, omit
the update feed at build time and enforce the package version via MDM.
The pin never authorizes a rollback. Invalid pins or windows block handoff.

An authentic release can raise the minimum for future connections. The
menu saves the signed manifest and signature in per-user preferences for
the channel and verifies them again when offline. Expiration prevents
installation and never lowers an existing minimum. Existing work can
finish, and disconnect, forget and revoke remain available. A damaged
record or a signing key change blocks new connections pending administrator
review. The local record is advisory across account resets. Use managed
policy or server access controls for mandatory enforcement across users.

To test the verifier with a disposable unsigned package on a Mac, run

~~~sh
xcrun swiftc -swift-version 6 -target "$(uname -m)-apple-macos14.0" \
  tray/macos/IPC/AgentIPC.swift tray/macos/Connection/CodeGrant.swift tray/macos/Updates/AgentUpdate.swift \
  tray/macos/Updates/UpdatePolicy.swift tray/macos/test/UpdateTests.swift -o /tmp/UpdateTests
/tmp/UpdateTests /tmp/Agent.pkg
~~~

For the optional loopback download test, use a new private folder containing
only agent.pkg. Serve it on 127.0.0.1, pass its port as the second argument,
and stop the test server when finished. The probe creates ephemeral signed
metadata and expects the unsigned installer to be rejected before handoff.

For release qualification, also exercise a real Developer ID installation,
signed XPC and Keychain use, coordinated multi-user job drain and recovery.
There is no automatic post-install rollback or cross-account drain.
