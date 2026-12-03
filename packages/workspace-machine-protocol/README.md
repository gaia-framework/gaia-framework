# Workspace machine protocol

Versioned management messages for the optional workspace machine agent. This package
contains schemas, canonical request digests and Ed25519 proof bytes; it does not implement
Docker, cloud SDKs, enrollment storage or Run orchestration.

Every lifecycle operation names its machine, owner, Computer, workspace and both
assignment/workspace generations. Strict schemas reject additional host/Docker options,
unsupported protocol versions, oversized frames and unpinned image references.
Transport authentication and assignment/epoch validation remain mandatory at each edge.
The contract alone does not qualify a machine provider.

## Machine management sessions

The ordinary agent negotiates `gaia.machine.management.v3` for enrollment, rotation,
capacity reporting and workspace operations. The native-capacity agent negotiates
`gaia.machine.v3` for its separately enabled route and handover operations.
Both use the frame schemas in `src/management/session/machineChannelFrames.ts`.
The challenge identifies the physical connection. After authorization, the connection
ID, generation and credential epoch bind commands and observations to that session.

Deploy the gateway and agents from the same release. An agent that omits the
subprotocol must be updated before it can connect. Operation digests, signed proofs,
capacity activation records and recovery journals have their own format versions.
Changing the session protocol does not rewrite those records.
