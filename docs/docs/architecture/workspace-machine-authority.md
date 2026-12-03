# Execution machine identity and authority

GAIA can place a Computer's workspaces on an enrolled Linux machine. The backend maintains the owner, assignment, session and outstanding operations. The agent connects outbound to the control plane and manages workspace containers on the machine. Workload containers do not receive agent keys or control-plane management credentials. Local Docker installations can run without a machine agent. [Placement options](./computers-management.md).

## Configure the control plane

Enable `workspace-machines.enabled` and set `audience` to the public `wss://` URL ending in `/workspace-machines/connect`. Configure the ingress and certificate for that hostname. Supply `authorityKey` as canonical base64 for 32 independent random bytes. Back it up with the control-plane secrets; changing the key does not re-encrypt existing operation credentials. For a private certificate authority, `callbackCaPem` accepts the public CA certificate.

A machine profile specifies the Linux architecture, the approved supervisor and workload image digests and the CPU and memory reservation. It is part of the persisted placement revision. Changing the default profile does not change which machine owns an existing workspace. See [local VM configuration](../deployment/local-vm-computers.md) or [Azure placement](../deployment/azure/personal-computers.md).

## Enrollment and operation delivery

An administrator or owner issues an expiring single-use enrollment token for the specific stopped Computer and user. The agent generates its own Ed25519 key. The backend records the assignment and issues short-lived connection credentials. The agent authenticates to the advertised connection endpoint. Workers use persisted authority through the control plane.

Each lifecycle operation binds its request digest and operation ID to the user, Computer, workspace and generations. Use the original operation ID when retrying. A lost acknowledgement can leave an operation with an unknown outcome. GAIA retains its original journal and checks the current assignment before dispatch or settlement. Turning off an agent or revoking its credentials prevents future authorized access but does not prove that its existing writers stopped.

## Retained storage

The agent checks the expected writable ext4 data mount and filesystem identity before placing work. Keep its private coordinates and receipts separate from the workload's writable files and home. Replacing a VM or recovering from an uncertain writer requires preserving the previous assignment and fencing its writer before mounting the same data elsewhere. [Storage requirements](./durable-workspace-storage-decision.md) · [Interrupted machine maintenance](./workspace-machine-maintenance-resolution.md).

## Initial native capacity admission

The optional `workspace-machines.initialNativeCapacity.enabled` setting requires enabled machine management, PostgreSQL, Redis-backed routing, matching migrations and a compatible signed native agent. It applies to the initial headless policy on an enrolled machine. A GUI workspace uses its own configured admission path.

Only the current authenticated management route can publish the active policy for an approved assignment. Held CPU and memory reservations persist across uncertainty. Disconnects and expiration do not release them. Read capacity after enrollment with the operator's authenticated machine API before starting work. [Installation steps and supported profiles](https://github.com/gaia-framework/gaia-framework/blob/HEAD/apps/workspace-machine-agent/deploy/README.md).
