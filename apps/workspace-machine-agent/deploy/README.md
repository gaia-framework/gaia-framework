# Optional Linux machine service

## Explicit initial native arm correction

The manual service-v1 path supports one narrowly closed initial attempt with its
original canonical header and durable arm, no SQL commit/publication, no guest
ACTIVE/seal, and no workspace writers. It preserves the original phase, policy,
preparation, identity and selection history. It does not recover an active native
generation, power/handover history, publisher-v2 service, changed host domain or
an arbitrary failed maintenance operation.

First independently authenticate and normally install the complete target release
with the existing `install-release.js` owner, without selecting it or replacing
the bootstrap. The owner backend separately approves a durable initial-arm
disposition binding the exact original header/arm and old/new release manifest,
raw/semantic configuration and native policy hashes. Both backend instances must
support this contract. A locally authored disposition JSON file is not accepted.

In the existing installation's documented writable operator mount namespace,
stage the exact next protected config and canonical native policy as root-owned
mode0600 files under the private fixed directory
`/etc/gaia/workspace-machine-agent/initial-arm-recovery-input/RECOVERY_UUID/`:
`config.json` and `native-capacity.json`. The target retains the same endpoint/CA,
disk, images, capacity, assignment, host domain and platform pins. Only the
independently authenticated target release and its selected native-policy binding
change. The product derives service-v1 from the genuine existing public key and
assignment, retaining the actual bootstrap authority-file hash.

Invoke the installed, independently verified target's maintained entrypoint:

```sh
/opt/gaia/node/bin/node /opt/gaia/workspace-machine-agent/releases/TARGET_RELEASE_UUID/apps/workspace-machine-agent/dist/maintenance/recover-initial-native-arm.js INSTALLATION_UUID RECOVERY_UUID
```

The command holds coordinator, operations, release and agent locks. It requires
the same boot and native cgroup birth, the original service process gone, zero
Docker containers including stopped ones, and no workspace/scoped writer state.
The service must be inactive/PID0 or the exact original failed invocation with
failed/failed, PID0, exit-code, ExecMainCode1 and ExecMainStatus78; ordinary unit
policy and bind checks remain strict. No failed-state reset is required.

Two ordinary authenticated v3 machine sessions fetch the backend-owned disposition
and settle its exact completion. They never request a pending policy, advertise
capacity, enroll, rotate, send READY/ACTIVE or open workspace admission. An existing-
schema `maintenance-pending.json` without startup authorization fences the older
installed launcher before configuration or selection changes. Publication moves
forward with the same recovery/selection identity; exact partial writes may only
be completed with the intended bytes. Old config/service/policy/selection bytes
remain in private append-only recovery history. The original bootstrap and native
preparation records are unchanged.

Only after local verification and the genuine backend completion response are
durable does the command retain and retire that exact closing guard. It does not
claim ordinary maintenance startup completed, fabricate native ACTIVE/sealed
records, start a service or enable boot startup. An interrupted or uncertain run
retains its guard; resume the same command and UUIDs, never edit records or create
another recovery identity to bypass it. Changed current bytes or unsupported state
refuse. The same completed backend disposition is fetched and settled idempotently.

Subsequent normal service startup receives an authenticated pending handoff carrying
that completed disposition. It appends the exact replacement policy while retaining
`policy.json`, and recognizes only the matching old two-record disposed family.
All other histories retain the complete sealed-family requirement. Fresh native
reconciliation and actual SQL publication remain mandatory before admission.

This app is only for an explicitly selected execution machine. Existing local Docker
installations keep working without installing it. GAIA's API and worker stay outside
the execution machine. The machine connection is outbound WSS; no inbound management
listener or Docker TCP port is required.

The installed GUI Computer has exercised unattended systemd startup after reboot,
retained-file readback and a real chat Run under the optional Compose agent.
Both backends observed it return to ready under the original systemd service.
The same standalone Computer also completed a chat Run on each side of a
publisher-signed upgrade and after a compatible rollback. All three files and a
file from before the upgrade matched on its original disk after rollback.
The GUI profile also completed a 75-minute asynchronous workspace command through
chat. Its supervisor renewed the executor credential and reconnected during the
Run. The workload kept the same process and returned a file matching the retained
disk after the owner approved continuation.

For browser access, choose an HTTPS origin reachable through the VM network
policy and approve its hostname and current public IPv4 addresses in the guest
GUI configuration. Firefox still verifies the destination certificate. For
filesystem-backed chat attachments, set `PUBLIC_API_BASE_URL` to the complete
browser-reachable API root, including its `/api/v1` prefix.

The [Compose package guide](compose/README.md) describes the host prerequisites
and the qualified signed image update for a separately enrolled Compose Computer.

The normal installed entrypoint separately passes a full-Run VM component campaign:
versioned configuration, token consumption, key rotation, duplicate-host refusal,
agent restart, approvals, artifacts and cancellation/recovery. It uses a fresh
retained disk and a private systemd configuration namespace, preserving the old
installation. This does not qualify normal Compose enrollment, installed upgrades,
rollback or the complete VM duration/model/security gate.

The native/Compose handback component preserves the same Computer, machine and owner
while renewing and rotating management credentials. Retained protected operations
are unchanged across package restart and handback. It reconstitutes selected public
bindings in an isolated control plane; it does not establish full backup/restore or
compatibility between different agent releases. Keep the latest rotated registration
with its retained key; an older successful fixture may contain a now-stale public key.

## Installation layout

The operator supplies root-owned Node 24 at `/opt/gaia/node/bin/node`, and a built,
dependency-complete agent release under `/opt/gaia/workspace-machine-agent/releases/`.
All code, dependencies and path ancestors must be owned by root and not writable by
workload users. The root-owned `current` symlink selects the installed release.
Keep the previous release and its manifest for inspection. An upgrade must stop and
drain the service before switching releases; a stopped agent does not stop workspaces.
Check retained-state compatibility for the specific release pair before rollback.

Use [config.example.json](config.example.json) as a schema example, replacing the
placeholder filesystem UUID and image digests. Store the actual JSON at
`/etc/gaia/workspace-machine-agent/config.json`, owned by root with mode `0600`; its
directory must be mode `0700`. Aliases, writable ancestors, extra settings, mutable
image tags and insecure endpoints are refused. `caPem` optionally supplies a public
CA certificate; TLS server identity is always checked. Configuration contains no
Run, cloud or machine private key.

The retained disk must already be mounted at the configured exact mountpoint and UUID,
with ext4, sufficient reserve and a root-owned parent that prevents untrusted renaming.
The agent never mounts or formats it and never creates a missing mountpoint. Private
agent identity, reservations and receipts live under `<mountpoint>/machine-agent`.
Workspace files, supervisor state and generation-specific sockets are separate under
`<mountpoint>/managed-workspaces`. Do not reset identity or receipts to retry a failure.

For a newly provisioned Hyper-V guest, an operator can unlock a per-VM encrypted
DATA volume after authenticated handoff and mount its ext4 filesystem before
starting the agent. See [operator-managed encrypted DATA](../../../scripts/workspaces/vm/linux-data/README.qualified-luks-data.md).

Place a fresh operator-issued one-use token in the separate root-only
`/etc/gaia/workspace-machine-agent/enrollment-token` file. It is removed and the
directory entry flushed after successful authorization. Later starts authenticate
with the retained Ed25519 key. The backend stores enrollment token hashes; do not
put tokens in command arguments, environment, images, Compose files or source control.

The sample [systemd unit](systemd/gaia-workspace-machine-agent.service) qualifies the
`/srv/gaia-data` layout. A different operator-selected data mount requires matching
`RequiresMountsFor` and `ReadWritePaths` settings. It unsets Docker context overrides
only for this service and does not change the host's Docker configuration. Root access
to the Docker socket is privileged machine-management access despite the unit's
filesystem and process restrictions.

After installing the layout and unit, use the installed entrypoint's `--check` to
verify the mount, Docker engine, images, architecture and capacity before enrollment.
It accepts no configuration path arguments. A check also refuses to compete with a
running agent's host lock. Start the service explicitly; enable boot startup only
when deployment and qualification are complete. `systemctl reload` requests an
authenticated key rotation, and `systemctl stop` drains management operations.
Neither browser disconnect nor a silent long command is a reason to stop compute.

## Release integrity before installation

Release tooling is opt-in and does not change the current release or start a service.
Stage the explicit `apps/`, `packages/`, `node_modules/` and `LICENSE` payload under
`/opt/gaia/workspace-machine-agent/incoming/<release UUID>`. The incoming directory
must be root-owned mode `0700`, with canonical root-owned parents. Root-owned payload
files/directories must not be writable by group or others, use privileged mode bits,
or contain special files. Dependency symlinks must resolve within the candidate tree.
Materialize hard-linked dependency outputs as independent files when staging the
payload (GNU `cp -a --no-preserve=links` preserves its internal symbolic links).

Use a trusted, already verified copy of the tooling outside the candidate tree:

```sh
node /trusted-agent/dist/release/create-release-manifest.js RELEASE_UUID SOURCE_COMMIT IMAGE_SHA256 linux/amd64
node /trusted-agent/dist/release/verify-release.js RELEASE_UUID TRUSTED_MANIFEST_SHA256
```

Creation exclusively writes and flushes `release-manifest.json`; it never overwrites
one. Verification checks all payload paths, modes, file bytes and dependency symlink
targets against the supplied digest, and refuses incompatible Node, architecture,
protocol or retained-state declarations. It never executes the candidate entrypoint.
The expected digest must come from an independently trusted distribution channel;
a digest supplied alongside an untrusted candidate does not authenticate that candidate.
Source/image fields are declarations, not hardware or build provenance attestation.

These commands only establish candidate integrity and declared compatibility at the
time of verification. They do not select `current`, fence old writers, migrate data,
restart a service, authorize a downgrade, or establish upgrade/rollback qualification.
Keep failed candidates intact and use a new release identity for a fresh attempt.
The existing service layout and default local Docker installation stay unchanged.
Filesystem acceptance cases additionally require the explicit
`GAIA_RUN_MACHINE_RELEASE_ACCEPTANCE=true` test flag and an isolated incoming volume,
as exercised by the optional component workflow. Ordinary agent tests do not enable
these cases against an operator's incoming directory.
Installed-selection acceptance additionally requires actual separate installed and
configuration mounts and refuses an existing normal `config.json` before writing.

## Verified installed entrypoint

The optional [verified-release unit](systemd/gaia-workspace-machine-agent-verified.service)
handles the dependency-complete payload layout without redirecting the older unit's
`current/dist/index.js` entrypoint. Its independently trusted bootstrap lives under
`/opt/gaia/workspace-machine-agent/launcher`, outside the selected release tree. All
bootstrap code and its ancestors must be root-owned and not writable by workload users.
Installing or enabling this unit is an explicit operator deployment action; the
existing installation and default Docker do not acquire it automatically.

The bootstrap reads only root-owned, private
`/etc/gaia/workspace-machine-agent/release.json`:

```json
{
  "version": 1,
  "releaseId": "00000000-0000-0000-0000-000000000001",
  "manifestSha256": "0000000000000000000000000000000000000000000000000000000000000000"
}
```

Replace both placeholders using independently verified distribution information.
The bootstrap accepts this legacy manual version1 record. The operator selector
writes version2 records with a fresh operation UUID, linked to its retained receipts.
Returning to the same payload therefore produces a new selection digest rather than
resurrecting an earlier operator's compare-and-swap authority. This selection format
does not change machine identity or workspace retained-state versions.
The selected payload must already be installed at the exact
`/opt/gaia/workspace-machine-agent/releases/<releaseId>` path. Selection accepts no
arbitrary filesystem path, extra arguments, tags or fallback. Before every start,
the bootstrap verifies the complete installed payload, compatibility and canonical
root-owned paths against this digest. It then loads the fixed normal entrypoint in
the same process. The normal entrypoint retains signal handling, key rotation,
host-wide flock and stop-and-drain ordering; no wrapper process owns those signals.
The explicit `--check` argument follows the same verification path before preflight.
The bootstrap also holds a cooperative release gate from before reading selection
until the normal entrypoint completes its drain. A competing selector cannot change
the pointer while a verified launch is still checking or running a payload.

The sample verified unit conflicts with the older sample unit, but that declaration
does not prove old workspace writers have stopped. Drain the running agent before
changing selection, preserve the previous payload/manifest/selection and use the
same retained identity and authority. The bootstrap does not install payloads, write
selection, stop another service, migrate state, roll back or auto-recover failed
starts. Automated activation, upgrade/rollback and consistent backup/restore remain
separate delivery gates. Do not repoint the old unit at the new payload layout.

## Explicit verified payload installation

After independently obtaining a manifest digest and staging the complete root-owned
payload under the fixed `incoming/<releaseId>` directory, use the trusted tooling
outside that candidate:

```sh
node /trusted-agent/dist/release/install-release.js RELEASE_UUID TRUSTED_MANIFEST_SHA256
```

Installation takes the cooperative release gate and normal agent host lock. It
refuses active agents, existing destination identities (including empty directories
and aliases), incompatible/tampered payloads, unsafe private directories and a
different destination filesystem. It verifies every declared path, mode, byte and
internal link, flushes payload files/directories, then renames the entire directory
into fixed `releases/<releaseId>`. No cross-device copy fallback is allowed.

Private, exclusive `installation-history/` preparation and completion receipts retain
the operation identity and independently supplied digest. Both incoming and installed
parent directories are flushed after the rename; the installed tree is verified again
before completion. An interrupted preparation without completion remains uncertain:
inspect both fixed locations and retained receipts before taking another explicit
action. Existing identities are never overwritten or automatically resumed/deleted.

This command does not fetch or authenticate a distribution, install the trusted
bootstrap, write selection, execute candidate code, start/stop a service, migrate
state or assert old workspace writers are fenced. The same digest supplied by an
untrusted archive is not an independent trust source. Host root remains trusted.
Full distribution, service upgrade/rollback and consistent backup/restore still
require their separate qualification gates. The existing Docker installation stays
unchanged.

## Publisher-authenticated private import component

The release package exposes `MachinePublishedReleaseImports` for importing a signed
distribution into a private admission store. It verifies a domain-separated Ed25519
signature over the exact descriptor, binds the descriptor to the manifest and payload
bytes, and checks the operator's expected source, version and compatibility tuple.
The existing strict archive reader verifies the same protected archive before writing
the extracted tree. A release UUID cannot be reused, even for identical signed bytes.

Trust must be provisioned independently of both the distribution and admission store.
The authority is disabled unless its protected policy explicitly enables it. Current
key and artifact revocations, policy-generation floor and minimum release version are
checked under the same mutation gate used by cooperating policy updates. Guarded use
rechecks current policy and the complete private tree; a copied receipt is insufficient.
Restoring policy data must not restore the independent generation floor to an older value.

The durable complete record distinguishes a committed private import from a precommit
failure. A write or sync uncertainty stays unknown. Later reporting failures cannot
relabel a committed import as uncommitted; serialized errors omit original error data.
All partial trees and failed records remain for inspection, with no automatic retry.

This component is not connected to the installation, selection or service-start CLIs.
Production signing-key custody, public trust provisioning, trusted tooling distribution
and bootstrap admission still require their own integration and qualification. The
Windows compiler, typed lint and three portable tests pass; 21 Linux/root/Node24 tests
require the hosted Linux component run. Synthetic signing keys exist only in test memory.
No production publisher is enabled by adding these modules.

## Initial trusted bootstrap deployment

Use an independently trusted operator tool outside the payload and the intended
bootstrap installation. After verifying and installing the complete tool bundle:

```sh
node /trusted-agent/dist/release/install-bootstrap.js RELEASE_UUID TRUSTED_MANIFEST_SHA256
```

This initial-only command copies the verified installed bundle into a fresh private
staging identity, preserves internal dependency symlinks, re-verifies and flushes the
entire copy, then atomically publishes the fixed `launcher` directory. It checks the
complete launcher/selector/installer tool set in the manifest and retains separate
private preparation/completion receipts under `bootstrap-history/`. The release
gate and normal native/Compose host lock exclude active agents and verified launches.
Source files, private configuration, release selection and retained identity are
unchanged. Copying does not execute any candidate code.

An existing launcher, including an empty directory or alias, always refuses. This
command does not update/replace an older bootstrap, start a unit, authorize a state
migration or erase interrupted copies/receipts. A missing completion is uncertain;
inspect original receipt and staging/destination before a new explicit action.
The trusted tool and digest must come from an independently authenticated operator
distribution. This local deployment command does not supply publisher authentication
or make a digest bundled with untrusted code authoritative. Complete service
upgrade/rollback and whole-application recovery remain separate gates.

## Explicit offline bootstrap replacement

New initial deployments also retain private `bootstrap-current.json` authority with
a fresh operation identity. An external independently trusted operator can replace
that bootstrap using the exact SHA256 of the original authority file bytes:

```sh
node /trusted-agent/dist/release/replace-bootstrap.js RELEASE_UUID TRUSTED_MANIFEST_SHA256 EXPECTED_BOOTSTRAP_AUTHORITY_SHA256
```

The command takes release then agent locks, verifies the existing bootstrap against
its completed installation receipt, verifies the independent target bundle and
refuses stale authority, a no-op target or an active native/Compose/verified agent.
It copies and verifies a new private tree, retains the original authority bytes and
all previous bootstrap files under `retained-bootstraps/OPERATION_UUID`, then publishes
the copied launcher and a fresh authority identity. Returning explicitly to an earlier
bundle cannot reuse an earlier authority checksum. No previous bootstrap is deleted.

Replacement uses two guarded directory renames, not an atomic filesystem exchange.
An exclusive durable `bootstrap-pending.json` intent precedes mutation. Only full
success archives that intent alongside separate preparation/completion receipts.
A surviving intent blocks updated verified launch, selection, payload installation
and bootstrap deployment/replacement until an operator inspects actual files and
receipts. There is no automatic resume, rollback, cleanup or pending-intent removal.
This is cooperative host maintenance, not a physical workspace writer fence.

Legacy bootstraps without the new authority file are refused; their history is never
inferred or automatically migrated. Use the operator tool outside the launcher being
replaced. This command does not authenticate a publisher, stop workloads or services,
change selected payloads/configuration/identity, start an agent or prove that an
arbitrary older agent version can safely read newer retained state. Service
maintenance, supported payload upgrade/rollback and interrupted recovery remain open.

## Explicit operator selection

The trusted operator tooling can atomically select an already installed, compatible
payload while the agent is stopped:

```sh
node /trusted-agent/dist/release/select-release.js RELEASE_UUID TRUSTED_MANIFEST_SHA256 EXPECTED_CURRENT_SELECTION_SHA256
```

The expected digest covers the exact bytes of the current private `release.json`.
Use the literal `absent` only for an intentionally empty initial installation.
An older digest cannot replace a newer selection; returning to an earlier payload
also requires the new current digest and full verification of that target. This
does not establish compatibility of arbitrary older agent code or authorize a
retained-state migration.
An already selected target refuses without creating another commitment against
the same digest. Competing updates must name distinct intended selections.

Selection acquires the release gate, then the same host lock used by normal native
and Compose agents. Active agents or competing verified launchers refuse without
stopping them. The selector never starts the candidate. Deploy the updated trusted
bootstrap and selector together: an older bootstrap does not participate in this
release-gate protocol and may not understand managed version2 selections. Keep
obsolete service entrypoints disabled during deployment.
The locks are cooperative and do not protect against a malicious root operator or
prove that workspace writers stopped.

Before replacing the pointer, selection exclusively writes and flushes a private
preparation receipt under `release-history/`, retaining the original selection bytes.
It flushes the new private file, atomically renames it, flushes the directory, then
retains a separate committed receipt. Neither receipt is overwritten. Failed or
interrupted attempts retain their files. A preparation without completion can leave
an uncertain result; inspect the actual selection and both receipts before issuing
another explicit compare-and-swap. Do not automatically replay, roll back, erase
history or reset machine identity. CLI errors are redacted and return exit78.

For a standalone Computer using the verified systemd unit, verify both signed
distributions with the incumbent operator tools and install the two payloads.
Keep the current selection, both manifests and the enrolled identity. Finish or
settle existing work, drain admission through GAIA and confirm the drain through
each backend serving that Computer. Stop the unit before invoking the selector.
Run the installed preflight for the selected payload, start the same unit and
reopen admission. Verify readiness through each backend and complete a new chat
Run that writes a file on the Computer.

For a compatible rollback, repeat that sequence using the previous payload and
the digest of the **current** selection. Confirm the operation created a fresh
selection receipt. Complete another Run and read back its file along with files
from before and after the upgrade on the same retained disk. The installed
standalone GUI qualification exercised this sequence with v0.1.49 and v0.1.50.
Native SQL capacity and full deployment recovery have separate acceptance criteria.

## Host operation admission during maintenance

Updated native and Compose agents hold a shared `operations.lock` for each entire
management operation, including its lifecycle queue, journal acceptance, Docker I/O
and durable terminal observation. Capacity reads use the same shared admission.
An operator can acquire the exclusive gate only when all these callbacks have
finished. Acquisition is nonblocking: a busy gate refuses before any maintenance
action. A closed gate reports zero capacity through the normal fail-closed capacity
callback and does not enter a new lifecycle callback or create its journal receipt.

A blocked management message receives `outcome_unknown/operation_conflict`, since
it may be a redelivery of an earlier accepted operation. Closing admission cannot
turn that history into a known unexecuted rejection or permission to replay it.
Unsafe or unavailable lock files fail rather than masquerade as gate contention.
The separate native/Compose installation and release locks retain their behavior.

This host admission primitive is joined by a durable maintenance transaction core.
The core closes admission, requires verified compatible bundles and independently
idle workspace/Docker state through a platform port, syncs an immutable private
intent before service stop, rechecks verification and idle state under the offline
locks, authorizes one selected startup, and requires authentication before completion.
There is no retry, automatic rollback, recovery or pending-intent removal command.
The fixed Linux systemd/Docker adapter and operator CLI now implement these steps.
Source and policy tests are not evidence of actual service activation, upgrade or rollback.

`maintenance-pending.json` and `maintenance-history/` live under the fixed private
operator configuration directory. A remaining intent closes operation/capacity
admission even after every cooperative lock is lost. Standalone install, selection
and bootstrap mutations serialize on `maintenance.lock` and refuse that intent.
Updated native/Compose entrypoints also refuse it. Only an updated verified bootstrap
in `gaia-workspace-machine-agent-verified@<installation UUID>.service` can exclusively
claim a startup ticket for its exact selected bytes, PID and systemd invocation.
An incomplete startup cannot consume the ticket again. Completion retains the
original intent and all private receipts; an interrupted transition stays uncertain.
The adapter supplies template/instance verification, compatibility checks and
read-only retained-state/Docker observations. Its actual authenticated service
activation and supported code upgrade/rollback still require native qualification.
Older agents and bootstrap bundles do not participate. Neither the core nor its
locks provide physical writer fencing or a SQL capacity reservation.

## Explicit Linux service maintenance

The optional instance template is
`systemd/gaia-workspace-machine-agent-verified@.service`. Installation is a separate
trusted operator step; the maintenance CLI never installs, enables, migrates or
adopts a service. Keep obsolete entrypoints disabled. Provision an installation UUID
under `/var/lib/gaia-machine-installations/<UUID>/` with private root-owned `input/`
and `release-root/` directories. The service and operator bind those directories to
the existing fixed configuration and release paths inside their own mount namespaces.
The original global configuration, payload pointer and default Docker path remain separate.

`input/` must contain the normal private version1 `config.json`, an existing verified
`release.json`, and private `service.json` with exactly these fields:

```json
{
  "version": 1,
  "installationId": "INSTALLATION_UUID",
  "assignment": {
    "machineId": "ORIGINAL_MACHINE_UUID",
    "computerId": "ORIGINAL_COMPUTER_UUID",
    "userId": "ORIGINAL_OWNER_ID",
    "assignmentGeneration": 1
  },
  "publicKey": "ORIGINAL_ED25519_PUBLIC_KEY_BASE64URL",
  "configurationSha256": "SHA256_OF_EXACT_CONFIG_BYTES",
  "bootstrapAuthoritySha256": "SHA256_OF_EXACT_BOOTSTRAP_CURRENT_BYTES"
}
```

Preserve the existing machine key, assignment and daemon-visible retained data paths.
The CLI refuses a missing identity, enrollment token, mismatched authority, uncertain
operation/reservation, unsafe alias or unknown retained directory. It reads existing
state without creating missing directories or credentials. Terminal workspace state
requires its admission fence and the separate older-generation writer-stop receipt;
a newer admission generation does not rewrite the stopped writer's binding.

Install the exact shipped template at
`/etc/systemd/system/gaia-workspace-machine-agent-verified@.service`. The only instance
drop-in is `10-retained-disk.conf` under the exact UUID-derived unit's `.d/` directory:

```ini
[Unit]
RequiresMountsFor=/srv/gaia-data-OPERATOR_DISK

[Service]
ReadWritePaths=/srv/gaia-data-OPERATOR_DISK
```

Use the exact configured mountpoint, limited to `/srv/gaia-data` or its lowercase
hyphenated suffix. Reload systemd after deliberate provisioning. The adapter verifies
the template/drop-in bytes, loaded properties, namespace bindings, actual root Node
PID/cgroup/command/capabilities and invocation. It does not fix an unsafe installation.

Both bootstrap and selected/target payloads must fully verify against independently
trusted digests and declare the supported `deploy/maintenance-contract.json` inside
their verified manifests. Old bundles lacking it refuse. This declaration is not
publisher authentication or proof of arbitrary state-schema downgrade compatibility.

Run the independently trusted external tool bundle outside the bound release path:

```sh
/opt/gaia/node/bin/node /TRUSTED_TOOL_BUNDLE/apps/workspace-machine-agent/dist/maintenance/run-maintenance.js activate INSTALLATION_UUID TARGET_RELEASE_UUID TRUSTED_MANIFEST_SHA256 EXACT_CURRENT_SELECTION_SHA256
```

The same five arguments support `upgrade` and explicit `rollback`. Activation requires
the target to be the existing selection and the unit inactive. Upgrade/rollback require
the verified current service active and a distinct target. The tool derives a fresh
zero-capability operator unit; it accepts no service name, path, shell command or
operation identity. It checks the actual local Docker inventory, including stopped
owned containers, active or uncertain Docker API actors, privileged/host-PID actors and writable retained
filesystem aliases. It never stops/removes those resources to manufacture idle state.
An unrelated retained Docker API container may remain only when its actual inspection
proves exited/PID0, not running/paused/restarting, and restart policy `no` with zero
retries. This does not authorize restarting it. Missing observations or any automatic
restart policy refuse. Stopped machine-owned resources and writable retained-storage
mounts still refuse. These cooperative observations cannot prevent an external root
from issuing a later Docker start; they are not physical writer fencing.

Admission stays closed through normal drain, PID0, offline CAS selection, one-shot
startup claim and the exact invocation's authenticated management event. The initial
contract uses the actual root service journal for that event. Authentication is not a
full provider/Run health check. No service auto-restart is configured. Failed and
uncertain operators/intent/receipts remain for explicit inspection; a wrapper timeout
does not kill, retry or infer the outcome of its still-running operator. No automatic
recovery or rollback command is provided. Native activation, actual code upgrade and
rollback, publisher distribution and production restore remain separate acceptance gates.

## Failure and recovery boundaries

An interrupted installation can be explicitly inspected without restarting it:

```sh
/opt/gaia/node/bin/node /TRUSTED_TOOL_BUNDLE/apps/workspace-machine-agent/dist/maintenance/inspect-maintenance.js INSTALLATION_UUID EXACT_PENDING_SHA256 EXACT_CURRENT_SELECTION_SHA256
```

This separate zero-capability operator takes the coordinator, admission, release and
agent locks, then verifies exact pending/receipt bytes, provisioned configuration,
complete installed/bootstrap trees, inactive PID0 unit policy, retained identity,
terminal workspace receipts and actual Docker inventory. Retained data is mounted
read-only in the inspector. This diagnostic mode does not make a read-only disk
eligible for normal writable execution. The command accepts only three references;
it has no service/path/command/recovery arguments and never stops or starts an agent.

The generated operator unit's journal contains an inspection ID and checksum for
a new private `input/maintenance-inspections/<inspectionId>.json` artifact. Original
pending and history bytes remain unchanged; stale checksums, receipt changes and
unsafe audit paths refuse. A legacy ticket is explicitly identified as lacking an
issuer reference. An issuer reference is not declared live just because it is present.
Every report has `resolutionAllowed: false`: service PID0 is not graceful application
drain, absent receipts do not prove no effects, and idle observations are not physical
writer fencing. Inspection does not resolve, clear or replay any intent. A deliberate
resolution protocol and actual fixed-service activation remain separate gates.

The updated shipped Compose agent requires the fixed host directory
`/var/lib/gaia-machine-installations` as a read-only bind at that same path, with
`create_host_path: false`. An operator must provision the root-owned catalog before
using this optional layout; Compose never creates it. Keep every retained private
installation and pending intent visible there. The normal Docker agent entrypoint
refuses an absent, writable or duplicate catalog mount before identity/configuration
startup. A container's empty image-local directory is not the host catalog. Native
services read the same fixed host directory directly. This does not make older
binaries participate, resolve any intent or register arbitrary configuration paths.

A restrictive umask must not make the public CA mount unreadable to the non-root
supervisor. The storage adapter explicitly sets the selected public CA mode, while
connection credentials remain private and the CA is not mounted into the workload.
The installed VM campaign reproduced this defect before the fix.

An interrupted command or provisioning operation remains uncertain until explicit
reconciliation; restarting the service is not permission to replay it. Keep failed
attempts, stopped resources, SQL and workspace data. A new attempt uses new operation
identities and its own evidence. Do not manually remove old ownership bindings or
redirect an unsupported placement to legacy Docker.

Managed Git and authenticated GUI delivery are not available in this checkpoint.
Workloads have no network, management credentials, journal mount or Docker socket.
Full VM contract journeys and both VM gates must pass before Kubernetes work starts.

## Closing an abandoned installation

The external trusted bundle supplies `dist/maintenance/quarantine-maintenance.js`.
It accepts exactly the installation UUID, raw pending checksum, raw selection
checksum, inspection UUID and raw inspection checksum. It accepts no path, unit,
command, operation ID or successor. This first version supports a prepared,
unclaimed attempt with an optional start receipt and no other maintenance history
or prior disposition. Existing quarantine state, extra history and claimed/completed
attempts refuse; there is no retry, adoption or recovery command.

The generated zero-capability root operator holds coordinator/admission/release/
agent locks, verifies the existing private identity/configuration/code and actual
idle unit/storage/Docker observations, and fsyncs an exclusive quarantine intent
before creating the one UUID-derived persistent instance mask. It observes the
authority again before mutation and after mask reload. Retained data is read-only
in this namespace. Creating the mask requires `/etc/systemd/system` writable in the
operator namespace; fixed code writes only the derived instance path, never the
template or unrelated units. Normal maintenance and inspection grants are unchanged.

Original pending/history/inspection/selection remain at their original paths.
Masked and terminal records retain `abandoned_outcome_unknown` and
`admissionAllowed: false`. A terminal record never opens the catalog or authorizes
startup. Updated startup/ticket/admission paths also refuse a quarantine intent if
the original pending is missing. No stop, force, unmask, reset-failed, automatic
rollback, identity creation, selection change or successor provisioning occurs.

This is source implementation, not full fixed-platform native acceptance or
permission to quarantine the retained normal installation. The normal interrupted
intent remains unresolved. Follow the [quarantine and successor protocol](../../../docs/docs/architecture/workspace-machine-maintenance-resolution.md)
for required independent qualification. Native successor authority and a container
host-quarantine witness remain unimplemented; Compose and context-free admission
remain closed.


## Initial native capacity on a verified manual service

The optional `nativeCapacityPolicySha256` configuration field selects only the
initial, headless static-policy1 path. It requires `pendingCapacityPolicyHandoff:
true`, a canonical `native-capacity.json` encoded by the protocol's
`originalNativeCapacityPolicyBytes`, and the exact SHA-256 of those bytes. GUI
configuration, transition/recovery settings and alternate policy versions refuse.
Ordinary configurations and private GUI continue through the existing transport.

Use the existing independently verified `install-release.js`,
`install-bootstrap.js` and stopped `select-release.js` flow described above.
This path requires the documented, trusted operator-provisioned service version1
contract, preserving an actually enrolled machine key and original assignment.
The installation UUID, exact config digest, selected release, bootstrap authority
and immutable native policy build pins must come from their actual independent
observations. A publisher-required service is a different authority contract;
this initial implementation cannot substitute a manual service record for it.
The publisher initializer and publisher upgrades are not enabled here.

Before native preparation, the sole verified instance must be stopped and have
its exact shipped unit template, disk drop-in, input/release bind mounts and
independently verified selections. The host must have the required root-only
Docker socket, fixed daemon configuration, pinned Linux/systemd/Docker/containerd/
runc/Node build, retained disk and immutable executor images. There must be no
container, previous native preparation attempt, unknown protected state, workspace
or existing native phase family. The already enrolled identity and a single
initial pending policy may be retained. Enrollment tokens and pending rotation
are not accepted by native service startup.

Within that installation's normal operator mount namespace, invoke the maintained
preparer without arguments using the independently verified tool bundle:

```sh
/opt/gaia/node/bin/node /TRUSTED_TOOL_BUNDLE/apps/workspace-machine-agent/dist/maintenance/prepare-native-capacity.js
```

The preparer owns the actual exclusive slice/drop-in creation, synchronous systemd
start, bounded empty-host checks and durable entered/completed records. Do not
write those records yourself or replay an entered/unknown attempt. Preparation
alone grants no execution authority. Start the original verified instance through
its existing ordinary systemd route only after successful preparation.

On the fresh empty host, preparation also enables every supported controller
advertised by the fixed cgroup2 root before starting the native slice. It makes
one additive write and positively verifies the complete result; failures retain
the original entered attempt. It never disables a controller or retries an
uncertain write. The policy-hashed slice template and native policy bytes stay
unchanged. Native birth and every confinement recheck require the complete set,
and retain the exact original ancestor digest comparison.

The preparer exclusively installs the owned standard OS rule
`/etc/tmpfiles.d/gaia-native-capacity-controllers.conf`. Normal
`systemd-tmpfiles-setup.service` applies its additive fixed-root write during
ordinary boot; no additional daemon is installed. The operator must retain the
normal tmpfiles boot ordering and qualify an actual reboot on the pinned host.
The rule records this kernel's available controller names. A changed kernel,
disabled/overridden tmpfiles setup, later controller removal or abnormal early
service startup may still make native admission unavailable: the runtime checks
the actual complete set and does not repair it. The preparer is post-enrollment
and cannot be replayed against populated history. To establish controllers before
enrollment, perform the same standard owned OS setup during fresh guest
provisioning. Neither this rule nor controller enablement can validate an old
partial-controller birth, retire an unknown writer, rewrite history or release
a capacity reservation. Shipping corrected code still requires its genuine
release/build-policy approval.

`run-selected-release.js` calls `runMachineAgent`/`createMachineAgent`; the exact
native opt-in constructs `MachineInitialNativeConnection` and the original
`NativeActiveMachineCapacityCoordinator`. They authenticate the existing identity
on v3, install only the authenticated initial pending policy, and use the original
v4 header/page/READY/COMMIT/ACTIVE exchange. The private execution generation is
minted only after the original native writes, positive physical sends, current
SQL publication and fresh confinement checks. Native Docker effects require that
same private generation, complete writer inventory and exact reservation authority.

The backend must independently enable its initial native-capacity composition on
PostgreSQL plus Redis, with current public migrations, exact current SQL F/R,
matching enrolled assignment, enabled machine profile and authenticated policy
registration. Guest WSS/HTTPS trust, immutable images, independent release digests,
build pins, host reserve and native service qualification remain deployment inputs.
`--check` remains the ordinary disk/image preflight; it does not prove native
activation. This source port has not qualified any installed native service.
Renewal, hosted power, other cold/transition/recovery and publisher service admission
remain refused. Disconnect or unsupported unknown phase writes can require separate recovery;
this path does not silently adopt an old actor or remint a historical generation.
