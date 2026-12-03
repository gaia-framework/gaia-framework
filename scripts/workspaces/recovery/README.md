# Quiesced recovery bundle preparation

The installed `gaia-recovery` command, its package export and its tests live in the [backend recovery operator](../../../packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/RunRecoveryDeployment.ts). This directory keeps the source-level utility exports and the original [guest bootstrap](ColdRecoveryGuestBootstrap.py). Run `gaia-recovery --help` to inspect the installed command without starting a recovery.

| Operator directory | Responsibility |
| --- | --- |
| [bundle](../../../packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/bundle) | Authenticate, seal and stage recovery data through private file handles. |
| [catalog](../../../packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/catalog) | Coordinate backups and restores, record outcomes and track the filesystem blob inventory. |
| [authority](../../../packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/authority) | Verify machine identity and produce the fixed source-observation programs. |
| [deployment](../../../packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/deployment) | Validate deployment plans, hold host authority and reconcile state. |
| [azure](../../../packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/azure) | Read and write Azure blobs and manage the cold recovery control plane. |
| [hyperv](../../../packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/hyperv) | Fence the original VM and coordinate physical disk export and restore. |

`RecoveryBundle.ts` seals, verifies and privately stages **already captured** recovery inputs. It uses Node.js built-ins and the ordinal string comparator from the GAIA workspace machine protocol package. It does not stop services, obtain backups, fence writers, extract archives, restore files/databases, rebind assignments or admit a machine. Full production recovery and its interruption campaign remain unfinished.

The controlled acceptance implementation in `packages/backend-core/test/acceptance/runs/machines/` supplies the existing capture shape. A complete capture needs these five private regular files; archive creation belongs to the capture coordinator:

| Component | Contents |
| --- | --- |
| `machine-data` | Retained workspace files/home, protected operation receipts, original machine private key/identity and assignment; preserve numeric owners/modes and daemon-visible paths in the archive |
| `application-database` | Consistent full application PostgreSQL dump, including SQL identity/reference data, schema and sequences |
| `redis-data` | Required quiesced Redis state/configuration |
| `backend-config` | Private application configuration and environment needed to read restored authority |
| `blob-data` | Complete referenced private blobs and their capture inventory |

The caller must establish one consistent quiesced cut, independently confirm old writers cannot restart, validate archive contents and record external prerequisites before sealing. An arbitrary or empty component can be encrypted; encryption does not prove completeness or consistency. Include PostgreSQL global roles/extensions/server configuration, application/protocol compatibility, OS/runtime/tool versions, mounts/storage identity, storage-provider dependencies, authentication dependencies and separately escrowed keys in the operator recovery plan. The encrypted `externalPrerequisites` field records that inventory; this module cannot satisfy it.

The v1 envelope is `GAIARCV1` (8 bytes), a fresh 12-byte random nonce, AES-256-GCM ciphertext, and a 16-byte authentication tag. The entire header is authenticated as AAD. Plaintext consists of a 4-byte big-endian manifest length, UTF-8 JSON manifest and each component in fixed manifest order. The encrypted manifest contains version 1, backup/machine/Computer identity, exact assignment generation, capture time, application/protocol versions, prerequisites and each component's byte length/SHA-256. Metadata is bounded to 64 KiB; total capture data is bounded to 1 TiB and streamed. Unknown format versions refuse. Compatibility with a particular installed application/protocol must still be checked by the future restore coordinator.

Supply a randomly generated 32-byte key through the API from separately managed private key storage. Keep its recovery identifier and escrow location in the independent operator inventory. Never pass the key through argv, logs or the manifest. The module neither generates long-lived keys nor overwrites/rotates existing keys. Key rotation requires resealing into a new backup identity with the separately managed new key, verifying it, and retaining the old key for every retained old bundle. Escrow recovery must be tested separately.

Sealing requires canonical absolute paths and single-link regular source files. Inputs are opened without following links and with nonblocking mode before checking their type, so a FIFO cannot wait for a writer. On POSIX, input files and the destination directory must belong to the invoking user and deny group/other access. The destination directory must already exist. Use an operator-controlled directory whose ancestry cannot be changed by untrusted users; the module is not a sandbox against a same-user attacker. Windows callers must independently establish private ACLs; portable mode bits do not enforce them there.

Sealing first hashes the sources, then rechecks the streamed bytes and source metadata while encrypting. It writes a fresh exclusive `destination.partial-UUID`, flushes the complete ciphertext, then publishes through an exclusive hard link and syncs the directory on POSIX. Existing destinations are never replaced. A successful publish removes its temporary link. Failures before publication leave an encrypted partial when a file was created; that directory entry has no pre-publication directory flush, so its retention across power loss is unproven. Failures after publication have an uncertain outcome: the partial, final name or both may remain, including a final single-link bundle if the final directory flush fails after temporary-link removal. Preserve every remaining object and inspect independently; a rejected sealing call is not proof that nothing was published. An interrupted attempt with both hard links is refused by verification until independently resolved. Basenames ending in `.partial-UUID` are reserved and refused by both sealing and verification, even with complete ciphertext; ordinary names or parent directories such as `.partial-history` are allowed. Filesystems without hard-link support refuse publication. Corrupt/truncated envelopes never return a verified manifest. Disk-full, host-crash durability and actual Linux filesystem qualification remain required live gates. Windows directory durability is not qualified.

Verification authenticates and checks every component without extracting plaintext. It requires the expected backup, machine, Computer and assignment identity from a trusted restore plan and compares all four exactly. It checks the exact ciphertext byte count, then rechecks file size/timestamps, device/inode, link count, ownership/mode and the canonical named path against the opened file before returning. A valid original prefix does not permit an appended tail or replacement during the read. These are bounded observations, not a lock against a future writer. It returns only after authentication completes. This check does **not** establish that an otherwise matching backup has not been retired or that newer SQL/receipt authority does not exist. The production coordinator must persist retirement/restore intent, fence all old authority, reject stale cuts, restore at approved paths, revalidate identity/SQL consistency and require renewed authentication before admission. No automatic restore/replay path is installed here.

`planRecoveryBundleRetention` produces a reviewable list, never a filesystem mutation. For every distinct machine/Computer/assignment it retains the newest requested count (at least one), plus all explicitly pinned backup identities. Only supply manifests freshly verified with their keys; unverified bundles, failed attempts and partials are outside the deletion candidates. Capture timestamps order retention only; they are not a freshness or fencing proof. Preserve original inputs, failed attempts, recovery checkpoints and any backup/key needed by an unfinished restore. Physical deletion and an operator's retention period require separate integration and authorization.

Supported recovery-point/time objectives remain unmeasured. RPO is bounded by the latest independently validated consistent cut; RTO must include prerequisites, key retrieval, fencing, data transfer/restore, verification and renewed authentication. This component makes no production RPO/RTO promise and does not close F2.

Use Node 24 and install the repository's locked Yarn dependencies. From the repository root, build the machine protocol before running the recovery suites that load the coordinator. The compatibility entries resolve TypeScript from backend-core through `tsx`.

```sh
yarn install --immutable
yarn workspace @gaia-framework/workspace-machine-protocol build
```

Run the filesystem and cryptography suite from the same directory.

```powershell
node --import tsx --test packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/bundle/RecoveryBundle.test.ts
```

The tests use only temporary synthetic files and random temporary keys. They do not access Docker, services, machines, storage providers or a control-plane endpoint.


## Authenticated private staging (unadmitted)

`stageRecoveryBundle` is a separate explicit Linux-only operator API. It requires the original expected backup/machine/Computer/assignment identity, an independently trusted SHA-256 of the complete encrypted envelope, one new operation UUID and an already private canonical staging parent. A hash is an input binding, not a signature or retirement/fencing authority. The caller resolves these from a reviewed private recovery plan; no public route or agent grant is installed. The staging parent must be outside active data/daemon-visible live targets. Existing `sealRecoveryBundle`, `verifyRecoveryBundle`, retention and v1 envelope defaults/signatures remain unchanged.

One source descriptor is opened without following links and held through both authentication passes. The first shared verifier/parser pass checks GCM/tag, framing, all fixed components/checksums, expected identity, exact ciphertext digest and original path/descriptor metadata before creating a stage directory or plaintext. Bigint same-open/named-path binding adds exact device/inode/nanosecond metadata/private-owner/link checks for staging. There is no verify-then-reopen of the bundle. Only then is `recovery-stage-<operationUUID>` created exclusively, with0700 mode, verified private owner/canonical directory, synced parent and an exclusive0600 preparation record. Existing operation paths refuse without overwrite/adoption/reinitialization.

The second pass uses the same source handle and shared verifier/parser, streaming bounded component chunks into five exclusive0600 read/write files named `<fixed-component>.capture`. Writes are awaited; source stays bound to its original metadata and independently trusted ciphertext hash, and GCM final/checksums run again. Changed input can leave only private unverified plaintext. Every staged component is flushed, fully rehashed through its already opened handle and matched to authenticated length/checksum and its exact bigint named-path binding. Unknown stage members refuse. Handles close before an exclusive synced `verified-stage.json`; the stage directory is synced afterward. No archives or SQL are imported, no live path is replaced, no old identity/key is modified and no new long-lived key is generated.

A returned `RecoveryAuthenticatedStage` and its private receipt always have `disposition: unadmitted`. They record operation, source digest/manifest, directory device/inode and each fixed capture's actual path/bytes/SHA/device/inode. They establish authenticated staging only. Before any future apply, an independently durable catalogue outside restored SQL/data must again authorize current/unretired backup/recovery generation; deployment-wide API/worker/SQL/Redis/blob writers and old machine/disk authority must be excluded under the selected trusted platform profile. A stop, mask, absent heartbeat, authenticated backup, copied receipt or this stage is not that fence. Full prerequisites/compatibility, archive inventories, restored SQL/receipt consistency and renewed exact recipient authentication remain required. Future apply must freshly validate stage references through held descriptors; returned paths are not perpetual immutable authority.

`RecoveryStagingError.stageDirectory` identifies an allocated attempt after failure, with a static sanitized message and no original cause/key/value. Failures preserve originals, preparation, partial captures and any marker; closing descriptors is the only cleanup. Nothing deletes, restores, retries or turns a failed stage into an admitted one. A final directory-flush or close failure can leave a complete-looking private receipt even though the call rejected: preserve it and require independent explicit reconciliation; the marker alone is never restore/admission authority. Partial entry durability across power loss, disk-full behavior and actual filesystem interruption qualification remain unproven. Linux owner/mode checks are required before plaintext; other platforms refuse this new API rather than treating Windows mode bits as ACL privacy. Legacy encrypted verification/sealing platform behavior is unchanged.

`RecoveryBundleStaging.test.ts` covers 21 Linux filesystem, cryptography and fault cases, plus one unsupported-platform case that runs on other systems. Linux fixtures use only fresh synthetic files and temporary keys and deliberately retain all attempts, including failed plaintext; they make no process, database, capture/apply or service call. Actual valid-GCM wrong component checksum/truncation, wrong key/digest/identity, no-output first-pass refusals, source aliases/permissions, consumed operation refusal, same-open append/rebind, staged content/inode alteration, sync uncertainty, bounded awaited writes and unknown membership are exercised. On Windows, the unsupported-platform check runs and the 21 Linux cases are skipped. Root/hosted Linux compile/lint/tests are separate from real F2 restoration, catalogue/retirement and deployment-writer qualification.

Run both suites together to check bundle preparation and staging.

```sh
node --import tsx --test packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/bundle/RecoveryBundle.test.ts packages/backend-core/src/modules/workspaces/infrastructure/recovery/operator/bundle/RecoveryBundleStaging.test.ts
```

These suites exercise synthetic recovery inputs. The separate F2 installation restore drill covers interruptions and measures RPO and RTO.

## Held-descriptor ciphertext publication follow-up (source only)

Sealing now keeps the newly written ciphertext descriptor open until exclusive publication and both directory flushes complete. Its original created device/inode/security identity, expected encrypted byte count and original private parent are checked. The named partial/final must match that held descriptor at each publication boundary. Only the expected link-count transition 1 (partial) to 2 (partial plus exclusive final) to 1 (final) is accepted; planned link/unlink ctime changes are observed afresh while payload size/mtime/identity/security stay exact. Before unlinking the temporary name, both final and partial are checked again. Any detected conflict stops the operation, closes descriptors and retains all remaining objects; there is no compensating foreign-path deletion, replacement or adoption. Final output close or directory-sync errors still reject even if a final name exists. Existing destinations are never overwritten.

The v1 envelope, manifest, cryptography, public signatures and authenticated unadmitted staging behavior are unchanged. This is a successful sealing/publication binding check, not restore eligibility, old-writer retirement, deployment-wide exclusion or full production recovery. Checks around pathname operations remain observations in the already required trusted operator-controlled parent. Node does not offer portable inode-conditional link/unlink; this does not claim an atomic namespace fence or sandbox against a concurrent same-user/host-root attacker. Windows ACL and directory durability remain external prerequisites; mode bits are not an ACL claim.

`RecoveryBundlePublication.test.ts` adds nine unexecuted actual-owner synthetic drafts: exact held-inode/ciphertext success, partial replacement, unexpected ciphertext growth/hard link, late partial/final replacement, parent replacement/privacy broadening and existing-final refusal. Three directory-sync/privacy cases require POSIX; all fixtures and conflicts are retained. The original14 component and22 staging test source bytes are untouched. No normal/local/hosted/runtime qualification is inferred here; root and independent source review precede any finite synthetic test execution.


## Exact framing reads (unqualified source follow-up)

Header and GCM-tag reads now accumulate positive short reads at explicit advancing offsets on the same held source descriptor. A zero-byte read before the bounded framing is complete still refuses as truncation; thrown I/O errors are not retried. Node's read length is a maximum, so a positive short read by itself does not establish EOF. The header is20 bytes and tag16 bytes: there is no unbounded polling or whole-ciphertext buffering. The v1 envelope, ciphertext, AAD/tag checks, expected identity, source/path metadata guards and keys are unchanged.

`RecoveryBundleShortRead.test.ts` adds seven unexecuted actual-owner drafts: five portable verifier cases cover short header/tag/both, zero-progress refusal and wrong-key authentication; two Linux-only staging cases cover both authenticated passes on one source descriptor and first-pass zero refusal before plaintext allocation. All use fresh synthetic captures and random temporary keys. They preserve their synthetic attempts and do not delete any backup or key. No production data, service, database, Docker, VM or provider is touched. This is not restore eligibility or an admission/fencing proof.

The production apply coordinator, independent durable current/unretired recovery catalogue, key-custody inventory and deployment-wide old-writer exclusion are still missing integration boundaries. The existing `MachineRunBackupRestore`/`QuiescedMachineDataRestore` are explicitly controlled acceptance owners (including fixed synthetic storage identity); they are not production restore ports and must not be adopted. The existing authenticated stage stays `unadmitted`. Consistent captures, archive/SQL/config/blob compatibility and full prerequisites, current generation, independent key retrieval, physical writer exclusion, interruption recovery, renewed authentication and measured RPO/RTO remain required. No schema, alternate ledger, runtime provider callback or restore activation was added.

Normal types/lint and the seven draft cases remain unexecuted here. Actual Linux filesystem/durability and full production restore acceptance are separate gates.

## Operator recovery coordinator (source candidate; no default deployment adapter)

`RecoveryCoordinator` now owns the ordered capture and restore use cases. It uses the
existing v1 encryption and authenticated staging APIs. `verifyRecoveryBundleWithDigest`
returns the ciphertext digest already computed by that same held-descriptor verifier;
`verifyRecoveryBundle` keeps its original signature/result and v1 bytes stay compatible.
The reviewed exact short-read accumulation is included unchanged.

Capture persists an exclusive intent before acquiring maintenance, validates externally
recorded prerequisites, checks the same current cut and writer exclusion around capture
and encryption, verifies the sealed envelope, then records the complete manifest/digest.
It deliberately leaves admission closed. Before writers advance this cut, the deployment
integration must durably retire it in the independent catalog. Capture timestamps order
inventory; they never establish freshness or exclusion.

Restore permanently consumes one backup through an exclusive full-plan claim before
staging or apply. The external catalog binds the original identity, assignment, cut,
compatibility, prerequisite evidence, escrow reference, public-key digest and envelope.
A new operation cannot adopt a failed claim. The stage is authenticated using the existing
Linux API. `RecoveryStageReader` opens every original capture read-only, checks named-path,
owner, privacy, inode, hash and closed membership, and retains those descriptors through
apply/reconciliation. It checks all captures again and closes them before authentication
or admission. Apply intent and reconciliation are durable checkpoints.

Only exact recipient/machine/Computer/assignment/public-key authentication plus renewal
can reach admission. The backup is retired and an immutable authorization is flushed
before the platform's exact-recipient admission CAS. An admission or final-close failure
can leave admission uncertain; absence of completion is never proof of no effects.
All claims, partials and authorizations remain. There is no catch-and-retry, automatic
resume, compensating deletion, assignment remint or restore over newer authority.

`RecoveryCatalogFiles` supplies an actual exclusive, append-only, fsynced Linux file
catalog in an already private canonical operator directory. Bounded same-open reads and
path/identity/privacy checks refuse replacements. Its durable claim prevents duplicate
use, and explicit retirement blocks old cuts. Its filesystem must be independently
retained outside every restored database/archive/target. The platform must verify that
placement; a pathname or copied catalog alone is not that proof. Cooperative observations
do not protect against hostile root or same-user namespace attacks, and power-loss
behavior still needs actual filesystem qualification.

`materializeRecoveryFileSet` is a concrete apply building block for approved, EMPTY Linux
private directories. It creates five exclusive capture files from held descriptors,
checks original hashes/identities, flushes and re-verifies output bytes and directory
identity, and preserves partial output. It imports opaque dump/config files; it does not
extract archives, restore PostgreSQL/Redis, configure services or admit anything.

The deployment port intentionally has NO default implementation or runtime registration.
An actual deployment must supply crash-persistent admission denial; API/worker/SQL/Redis/
blob and machine old-writer exclusion including aliases/restart paths; independently
current/unretired-cut checks; compatible full capture/import inventories and approved empty
daemon-visible destinations; global PostgreSQL roles/extensions/config and all external
prerequisites; complete SQL/receipt/identity consistency; separately recovered escrow keys;
and authenticated management renewal plus exact-recipient admission CAS. A host lock,
stop, mask or missing heartbeat cannot implement that contract by itself. Port adapters
must sanitize their errors and never log credentials. No key bytes enter the catalog.
The existing maintenance coordinator is a host-side contributor, not deployment-wide
exclusion; the acceptance backup fixture is not installed as a production adapter.

The new `RecoveryCoordinator.test.ts` has 21 synthetic cases: eight portable
capture/validation cases and thirteen Linux catalog/staging/apply cases. It uses real
crypto, the real catalog and held-stage reader; its success case materializes all five
captures into fresh owned private filesystem outputs and reconciles original bytes.
Only deployment exclusion, consistency and renewed-authentication observations are
injected. Cases refuse stale/changed cuts, absent keys, repeated/retired claims, bad
approved destinations, partial apply, reconciliation mismatch, changed authentication,
lost exclusion, retirement persistence failure, uncertain admission and stage mutation.
Synthetic directories/partials are retained for inspection. Existing 46 test bodies and
the seven reviewed short-read cases are unchanged.

Windows component qualification passes strict types and owning lint. The 74 selected
cases complete with 32 passes, 42 explicit platform skips and zero failures. The
coordinator contributes eight passes and thirteen Linux-only skips. Optional CI now
requires all 28 short-read/coordinator cases to pass on Linux without skips; that
hosted result remains separate from the Windows evidence.

This is an operator coordination implementation and actual file-set import mechanism,
not full production disaster recovery, old-writer fencing, complete archive/database
restoration, measured RPO/RTO or F2 acceptance. No public API, startup hook, deployment
credential, real private bundle, key, machine or retained campaign is touched.
