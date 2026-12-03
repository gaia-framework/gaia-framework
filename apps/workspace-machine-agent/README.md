# Workspace machine agent

The optional agent runs inside an enrolled Linux Computer. GAIA sends authorized lifecycle requests over an outbound WSS connection. Local Docker execution can run directly on the backend without a machine agent.

The agent maintains a protected local identity and operation journal.
Machine-generated Ed25519 keys survive restart; an interrupted rotation retains the
active and prepared key until explicit acceptance. Operation receipts retain owner,
Computer, workspace, assignment generation and request digest. Unknown/rejected
outcomes cannot be changed into a successful result by retrying the same request.

The wire contract is in `@gaia-framework/workspace-machine-protocol`. It accepts narrow
lifecycle messages with pinned images, bounded resource settings and complete bindings.
It does not expose Docker definitions, arbitrary host paths, shells or tunnels.

The outbound WSS connection now exercises enrollment, reconnect, short-lived credential
renewal, interrupted key rotation and revocation against a real backend authority and
SQLite/PostgreSQL persistence. TLS server identity is validated; there is no insecure
TLS switch. Enrollment and credential tokens are stored only as hashes by the backend.
Agent credentials stay in private fields and are not passed to subprocess environments.
GAIA registers the management gateway when the operator enables machine management. The authority-only fixture receives no Docker
socket. A separate opt-in native Linux fixture now exercises actual agent-managed
workspace lifecycle against the local Docker socket inside the qualification VM.

Accepted lifecycle requests are journaled before acting. Repeated accepted requests
call reconciliation; they do not call the start action again. Unknown outcomes remain
sealed. A revoked credential proves loss of authority, not that a previous disk writer
has stopped; replacement remains refused until the separate fencing path exists.

The retained-disk guard requires an exact operator-configured ext4 mount and filesystem
UUID, a writable filesystem and an available-space reserve. It never creates a missing
mountpoint. Real Linux tests cover missing mounts and aliased paths. The actual Ubuntu
guest passes exact ext4 identity, missing-mount rejection and retained bytes after
reboot; those storage checks do not complete the VM execution-provider gate.

Read-only machine preflight verifies the local Docker daemon, pinned role images and
architecture before resource admission. It reports physical totals, not available
capacity or a reservation. The initial new-machine profile requires rootful Linux
Docker. The client refuses ambient `DOCKER_HOST`, TLS and context overrides so storage
on one machine cannot accidentally be combined with another daemon. Unset these only
in the optional agent service's environment; keep existing Docker configuration intact.
Lifecycle metadata reserves configured CPU and memory before resource creation and
survives restart. Uncertain provisioning retains its reservation until explicit
writer fencing. Each workspace gets separate files, protected supervisor state and
generation-specific action sockets on the retained disk. A new generation requires
an explicit stop and confirmation/removal of both old containers. The data mount is
root-owned and not writable by non-root host processes; unmarked directories and
aliased paths are never adopted. Owner deletion removes only verified workspace data.

Private Run connection authority travels outside the journaled operation identity
over authenticated WSS. It is staged only in the supervisor's private file, never
workload environment, lifecycle receipts or Docker configuration. The supervisor
mounts workspace files read-only. GUI profiles require matching pinned supervisor and
workload images and an explicit GUI delivery policy.

The optional installed entrypoint requires root-owned Linux, Node 24, a private fixed
operator configuration and verified ext4 storage. A host-wide cooperative `flock`
prevents duplicate services from reserving the same capacity. Shutdown stops management
admission and drains accepted lifecycle I/O before releasing the lock. Neither that
lock nor credential revocation proves that a workspace writer stopped.

## Source layout

- `src/workspaces` owns workspace lifecycle, owner binding, retained records and performance sampling. The `capacity` and `native-capacity` directories contain admission and native resource checks.
- `src/maintenance` contains the installed maintenance commands. Their implementations are grouped under `activation`, `inspection`, `native-capacity`, `quarantine`, `successor` and `systemd`.
- `src/release` contains the installed release commands and recovery readers. The `archive`, `bootstrap`, `installation`, `manifest` and `publishing` directories implement packaging and verification.

See the [installation guide](deploy/README.md) for the root-owned systemd layout, operator commands and Linux maintenance procedure.
