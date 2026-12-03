---
sidebar_position: 3
---

# Multi-Instance Backend

Start with [Kubernetes Installation](./kubernetes.md) for cluster preparation,
chart dependencies, credentials, storage, installation and HTTPS exposure.

For an Argo CD layout with deployment-owned configuration and external secret
management, see [Argo CD Deployment](./argocd.md).
The portable `charts/gaia-backend/examples` directory also contains standalone
and distributed values that can be rendered directly without personal provider
or infrastructure configuration.
See [Versioning And Release Channels](./versioning.md) for immutable GitVersion
image tags and the `alpha`, `beta`, and `latest` publication policy.

GAIA preserves a single-process deployment by default and exposes an explicit distributed
profile for Kubernetes, HPA, or another replicated runtime.

For [GPT-Live](../core-concepts/live.md), the accepting API instance owns the client/provider sockets
and audio. Durable task execution follows GAIA Runs; PCM must never enter Redis fan-out or job queues.
Use the [Live qualification checklist](../using-gaia/live/live-voice-operations.md#qualification-checklist) for distributed-runtime validation before rollout. Disabling Live admission retains durable call records and legacy Realtime calls.

```yaml
runtime:
  deploymentMode: standalone
  processRole: combined
```

The default continues to support SQLite, memory queues, optional Redis, inline workers, and
automatic startup migrations. Nothing becomes distributed merely because two standalone
processes happen to point at the same database.

## Production Topology

```mermaid
flowchart LR
  LB["Load balancer"] --> A["GAIA API pods"]
  A --> PG["PostgreSQL"]
  A --> R["Redis"]
  W["GAIA combined workers"] --> PG
  W --> R
  A --> B["Shared blob storage"]
  W --> B
```

Use the distributed profile for every API and worker process:

```yaml
runtime:
  deploymentMode: distributed
  processRole: api # api or worker
  routing:
    provider: redis
  rateLimiting:
    provider: redis

database:
  type: pg

cache:
  redis:
    enabled: true

queues:
  defaultProvider: bullmq

userEvents:
  deliveryMode: durable

maintenance:
  hostMode: dedicated-worker
  lock:
    enabled: true
```

Distributed startup also requires dedicated maintenance, memory indexing, conversation-recall
indexing, and code-review worker modes when those capabilities are enabled. Interrupted
in-memory Run cleanup must be disabled. Maintenance locking is mandatory and Redis lock loss
aborts cooperative tasks between batches. Local Docker runtime execution is also rejected;
distributed runtime execution must use ACI. Enabled workspaces must use a durable enrolled-machine default or a Kubernetes
pool default. Enabled profiles cannot depend on a backend host Docker socket. Invalid combinations fail before the process begins serving traffic.

ACI one-shot Runtime execution also requires a protected subnet and one private Azure File Share
per execution. The subnet's NSG must allow required ACR and Storage infrastructure traffic while
denying arbitrary outbound internet access. Runtime input, internal notebook state, and
`/mnt/data` outputs use separate directories on that private share; the container group and share
are deleted after publication, with maintenance reconciliation for expired resources after crashes.

Workspace artifact bytes are uploaded directly from the executor to an API instance over the
scoped Workspace Run token and then committed through shared object storage and PostgreSQL. The
request body is streamed rather than routed through Redis or WebSocket frames.
Workspaces use `/workspace` and upload selected `artifacts/...` files before deletion. Azure Blob Storage is required because filesystem storage is standalone-only.

## API And Worker Roles

Initial-owner bootstrap runs only in API processes. API replicas serialize first-owner creation
through the singleton `owner_bootstrap` row, so one transaction creates and seals the authority
while competing replicas accept the same winner or reject conflicting configuration. Worker
processes never attempt bootstrap. Remove the initial-owner secret values after the first
successful rollout. See [Initial Owner Bootstrap](./owner-bootstrap.md).

The same backend image supplies both roles:

| Role | Command | Responsibility |
| --- | --- | --- |
| API | `node build/start.js` | HTTP, SSE, WebSockets, authentication, intake |
| Worker | `node build/workers/index.js` | Runs, scheduling, webhooks, device-event evaluation, user-event delivery, indexing, maintenance, code review |
| Migration | `gaia-backend migrate` | Apply Knex migrations before a rollout |

API pods never start inline durable workers in distributed mode. Combined workers initially use
fixed replicas. BullMQ queue depth and lag metrics are available for later KEDA or external-metric
scaling without changing the application architecture.

Each process has a stable instance ID. Kubernetes supplies `metadata.uid` through
`GAIA_INSTANCE_ID`; other environments use a process-stable hostname and random suffix.

## Socket Routing

WebSocket objects stay inside the API process that accepted them. Redis contains only short-lived
ownership and routing data:

```text
session or workspace run
  -> owning instance and generation with TTL
  -> routed invocation ID
  -> bounded request/reply streams
```

The local-agent and workspace services call application-facing routing ports. Standalone adapters
invoke the local socket directly. Distributed adapters route to the owner generation and persist
only invocation metadata and hashes in PostgreSQL.

An invocation ID is replay safe. Reusing the same key for different content is rejected. A timeout
after a potentially destructive command was delivered becomes `outcome_unknown`; GAIA does not
automatically repeat the side effect. PostgreSQL retains the terminal or uncertain invocation
decision after the short-lived Redis reply expires, so a later retry cannot reopen the side effect.
An old pod cannot remove ownership registered by a newer connection generation.

Disconnect and delete operations first update durable session authority and then route a bounded
socket-close request to the current owner generation. A missing owner is idempotent success; an
unacknowledged close is recorded through sanitized telemetry and the durable disconnected state
still prevents new commands.

Scheduled conversation and bot delivery is fanned out to active API instances through Redis.
Acknowledgements distinguish a locally matched socket, a confirmed disconnection, and a timeout.
Workers do not treat the absence of a local socket as proof that the user is disconnected.

## Durable Claims And Idempotency

Distributed authority lives in PostgreSQL and Redis rather than process-local maps:

- each Run event obtains its sequence through one atomic PostgreSQL upsert in
  `run_event_sequences` when Redis transport is enabled. The allocation commits before
  publication or event append, so replacement allocators cannot reuse outstanding IDs after
  Redis state loss. Terminal cleanup retains the high water; deleting the owning Run cascades
  to its counter. This adds one database write per event;
- speculative Run deltas are written to the shared Redis replay buffer before publication. Redis
  buffer failure stops distributed execution; allocated identities remain reserved in PostgreSQL.
  Standalone continues to use the process-local buffer;
- general webhook delivery identity becomes the execution-run idempotency key and queue job ID;
  startup reconciliation re-enqueues queued database Runs after a lost queue acknowledgement, and
  an explicit redelivery replaces a retained terminal failed BullMQ job without disturbing active
  duplicates;
- connected-device events and their evaluation rows are committed together, then workers claim
  evaluations with leases;
- MQTT gateway replicas for one deployment consume uplinks through one configured shared-subscription
  group and lease commands from PostgreSQL. Their broker sessions use clean start and zero expiry so stopped
  replicas cannot absorb results. Separate deployments sharing a broker and topic root require distinct
  groups. Redis wakes live waiters, while PostgreSQL remains authoritative for command, acknowledgment,
  and artifact-transfer state;
- watcher/event and watcher/event/effect uniqueness prevents confirmed effects from being
  repeated; an uncertain destructive effect is retained as `outcome_unknown`;
- durable user-event delivery uses leased claims for immediate publication and worker replay;
  each user's sequence is claimed in order while different users remain parallel, and consumers
  still deduplicate by event ID and sequence because a publish acknowledgement can be lost;
- external placeholder user and linked identity creation occur in one database transaction, and
  a uniqueness loser reloads the winning account before caching it.
- connected-device enrollment, authentication challenges, TOTP recovery codes, OAuth state, and
  refresh-token rotation use database compare-and-set operations; a race loser cannot reuse the
  winner's one-time authority;
- account recovery uses versioned transitions, a completion operation claim, and deterministic
  post-commit effects. Ambiguous email delivery is retained as `outcome_unknown`;
- integration credential refresh uses a renewable database lease plus credential versioning, so
  provider token rotation is single-owner without making Redis a security authority. Lease
  acquisition does not advance the credential version; only a completed refresh or durable
  reconnect decision can be observed as a new credential generation;
- scheduled work renews its processing lease and stops effects after confirmed lease loss. Its
  execution and delivery records are recovered by deterministic identity;
- conversation cursors, push failure counts, preferences, pending email reservations, passkey
  counters, and workspace terminal state use monotonic or conflict-aware writes rather than
  process-local read-then-write decisions.

Standalone mode uses the same persistence contracts where enabled. Its in-memory queue and local
routing adapters remain valid because one combined process owns the work. Standalone direct user
events remain worker-free; standalone durable user events run their delivery worker inline.

## Rate Limiting

Every limiter uses a namespaced store factory:

- standalone uses the existing process-local memory store;
- distributed uses atomic Redis counters shared by every API replica.

Authentication, recovery, enrollment, credential, upload, callback, and destructive integration
limits fail closed when Redis is unavailable. The broad API limiter fails open to avoid a complete
outage; readiness and sanitized metrics still expose the degraded dependency.

Configure trusted proxy handling at the ingress and backend together so the limiter sees the
intended client address. Do not trust arbitrary forwarded headers from the public internet.

## Migrations

`database.migrations.mode` supports:

| Mode | Behavior |
| --- | --- |
| `auto` | Apply pending migrations during startup. This remains the default. |
| `validate` | Fail startup when any migration is pending. |
| `disabled` | Do not inspect or apply migrations. |

Set `migrations.job.enabled: false` to have replicated Pods apply pending migrations on startup.
GAIA coordinates PostgreSQL migrators with a database advisory lock before Knex initializes either history.
When the Helm migration Job is enabled, the chart automatically makes it the sole
`auto` migrator and starts API and worker pods in `validate` mode. This separates schema mutation
from HPA rollout timing without changing local development. The Job defaults to a 900-second
active deadline so an unschedulable image,
dependency outage, or stalled migration cannot leave a Helm or Argo CD rollout pending forever.
Set `migrations.job.activeDeadlineSeconds` to a value that covers the slowest measured production
migration while still bounding rollout recovery.

### Cutover From Redis Run Event Counters

The first deployment containing `20261020000200_create_run_event_sequences_table`
requires a maintenance window. Old processes allocate Run sequences in Redis and new
processes allocate them in PostgreSQL. These versions cannot allocate concurrently:
independent counters can issue the same identity. Knex migration serialization does not
make this transition safe for an ordinary rolling deployment.

1. Stop new Run admission and every producer of scheduled or background Runs. Drain the
   old API and worker fleet, including event publication and pending durable appends.
   Parked approvals or voice tasks may retain their durable snapshots after their current
   transitions finish. Verify that no old process can allocate or publish another event.
2. Stop all old API and worker processes before applying this migration. Do not force
   through an incomplete drain: unpublished Redis-only allocations cannot be reconstructed
   from PostgreSQL. Recover the old fleet and finish its drain before proceeding.
3. Run the migration once against the shared database. It seeds each counter from the
   maximum retained event sequence and recovery projection sequence. The projection matters
   when terminal event retention has already pruned the original events.
4. Start only the new API and worker version with migrations validated. Verify role
   readiness, ordinary Run completion and recovery before reopening admission.

After new allocations begin, an image rollback to the Redis allocator also requires a
complete drain and an explicitly reviewed counter reconciliation. Restarting old images
or dropping the new table can reuse identities. Keep admission closed and use a forward
repair if that reconciliation has not been established. This guide does not claim a
mixed-version upgrade or rollback qualification.

The opt-in local rehearsal in
[`WebDistributed.acceptance.ts`](https://github.com/gaia-framework/gaia-framework/blob/main/packages/backend-core/test/acceptance/web/WebDistributed.acceptance.ts)
uses `GAIA_WEB_DISTRIBUTED_CUTOVER=1` with owned PostgreSQL/Redis containers. It
closes two legacy protocol producers' admission, holds an allocated event before
its SQL append, rejects migration until the append commits and both producers
exit, then exercises the actual compiled migration and SQL allocator above retained
event/projection high-water marks. Current-candidate native Run completion and
queue reconstruction follow in a separate runtime schema. This rehearses the
counter safety gate; it is not an old-release application rollout, a production
database migration, or proof that every production event publisher has drained.
Operators still need a complete fleet/producer inventory and a verified drain of
their real event publication paths before executing the maintenance-window steps.

### Redis Interruption And Queue Reconstruction

PostgreSQL retains Run snapshots, processing leases, event identities and web retrieval
attempts. Ordinary worker startup and interval scans can reconstruct erased queued jobs
after Redis loses its queue data. A worker delays delivery before acquiring a processing
lease or starting a Run until the separate managed Redis event transport is connected;
BullMQ's own connection becoming ready is insufficient. This delay does not consume a
failed attempt or repeat a provider request. SQL ownership and terminal-state checks still
govern duplicate delivery and cancellation. Uncertain dispatched web requests retain their
reservation and are not automatically issued again.

The isolated web acceptance harness covers a five-second AOF outage and a nonpersistent
Redis stop/start with an in-flight Run, an erased queued Run, independent client reconnect
ordering and concurrent PostgreSQL allocators. Redis live buffers, cancellation and event
fan-out still require Redis availability; this is bounded recovery evidence, not a claim
that arbitrary in-flight work continues through every outage. Retain an appropriate Redis
durability policy. PostgreSQL outages, Kubernetes rollouts, long outages and production
capacity require their own qualification.

## Health And Shutdown

The backend exposes:

- `/health`: compatibility response;
- `/health/live`: process liveness only;
- `/health/ready`: initialization, role dependencies, routing host, and drain state.

Worker pods expose the same paths on their configured health port. Kubernetes `preStop` creates the
drain marker before termination. Readiness fails first, HTTP stops accepting work, worker leases
drain, WebSockets close with restart guidance, and Redis ownership is released by compare-and-delete.

Liveness must not fail merely because PostgreSQL or Redis is temporarily unavailable. Dependency
outages belong in readiness so Kubernetes does not amplify an external outage with restart loops.

## Helm

The chart keeps standalone-compatible root values. Standalone is intentionally
one combined replica and rejects HPA; use distributed mode for horizontal
scaling. Distributed mode also requires an immutable SHA-256 image digest, a
full 40-character source commit tag or an immutable semantic release tag. The
distributed example is:

```powershell
helm upgrade --install gaia charts/gaia-backend `
  -f charts/gaia-backend/values-distributed.yaml `
  --set-string image.digest=sha256:<64-hex-image-digest>
```

The example creates one API Deployment managed by the HPA, one fixed-size combined worker
Deployment, an API-only Service and PDB, and an optional pre-install/pre-upgrade migration Job.
Credentials remain in `envSecretName` or an external secret controller. To assign roles to separate Deployments with their own resources and replicas, see [Background workers](./workers.md).

Distributed profiles set `EMBEDDING_INDEXING_HOST_MODE=dedicated-worker` alongside the memory and
Conversation-recall worker modes. The combined worker Deployment drains generic knowledge
generation rebuilds. API replicas never perform that work. Disabling the host is explicit and
leaves building generations inactive rather than mixing partial projections into search.

If approvals and direct Anthropic or an Azure Claude Messages deployment are enabled, that Secret
must include `TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY`. API and worker replicas must use
the same stable 64-character hexadecimal value so any replica can resume the encrypted checkpoint.
Resolve or cancel pending Claude approvals before rotating it.

Shared object storage is a readiness dependency when enabled. Provision the
explicit `BLOB_STORAGE_BUCKET_NAME` before migrations and workloads start.
The Compose and Kubernetes acceptance fixtures use Azurite plus GAIA's idempotent
object-storage preparation command; API and worker replicas remain validation-only.

Preferred anti-affinity and topology spreading use `ScheduleAnyway`, so a small single-node
development cluster can still schedule the workloads.

Validate changes with:

```powershell
helm lint charts/gaia-backend
helm template gaia-standalone charts/gaia-backend
helm template gaia-distributed charts/gaia-backend `
  -f charts/gaia-backend/values-distributed.yaml
```

CI runs strict Kubeconform validation against both rendered profiles.

## Local Distributed Acceptance

An opt-in Compose topology lives at
`infra/compose/distributed/docker-compose.yml`. It contains two APIs, two workers, PostgreSQL,
Redis, Azurite, an idempotent private-container initializer, a migration command,
and an nginx load balancer:

```powershell
$env:GAIA_COMPOSE_POSTGRES_PASSWORD = "$(New-Guid)$(New-Guid)"
$env:GAIA_COMPOSE_INITIAL_OWNER_EMAIL = "you@example.com"
$env:GAIA_COMPOSE_INITIAL_OWNER_PASSWORD = "<strong-local-password>"
docker compose -f infra/compose/distributed/docker-compose.yml up --build
curl http://localhost:18081/health/ready
```

The environment uses the ignored backend `.env` for normal application credentials. It does not
download models, execute workspace source, or persist routed command payloads. The two generated
Compose passwords are process-local test credentials; generate fresh values for every acceptance
environment and clear the variables after teardown. The owner values are used only while creating
the first owner in a fresh database.

The Compose network is project-scoped. Override host ports when another local stack is already
using the defaults:

```powershell
$env:GAIA_DISTRIBUTED_POSTGRES_PORT = "56432"
$env:GAIA_DISTRIBUTED_REDIS_PORT = "17380"
$env:GAIA_DISTRIBUTED_AZURITE_PORT = "11100"
$env:GAIA_DISTRIBUTED_API_PORT = "18181"
$env:GAIA_COMPOSE_AZURITE_PUBLIC_BLOB_ENDPOINT = "http://localhost:11100/devstoreaccount1"
```

When the Azurite host port changes, update the public endpoint in the same shell so signed browser
URLs remain reachable from the host. The backend continues to use the service-internal endpoint.

The Kubernetes harness in `packages/backend-core/test/acceptance/kubernetes` provides progressively stronger local
gates:

```powershell
yarn test:kubernetes-acceptance -Stage StandaloneRaw -Image $image
yarn test:kubernetes-acceptance -Stage StandaloneHelm -Image $image
yarn test:kubernetes-acceptance -Stage DistributedHelm -Image $image
yarn test:kubernetes-acceptance -Stage DistributedFaults -Image $image
```

`-Stage All` runs every stage. It requires the explicitly selected two-node Docker Desktop context,
owns only labeled acceptance namespaces, removes transient standalone resources, and leaves the
distributed installation running by default. Reports under `out/kubernetes-acceptance` contain
commit/image identity, tool versions, timings, placement, replica transitions, and pass/fail
outcomes without application payloads or credentials.

Personal GitOps overlays do not belong in the reusable framework chart. A private operations
repository may consume this chart from an exact commit through an Argo CD multi-source Application
and supply environment values through `$values`. The optional migration Job carries Helm
pre-install/pre-upgrade annotations, which Argo CD maps to its PreSync lifecycle. Repository
credentials and runtime Secrets must remain external to both repositories. Keep its active deadline
enabled so a failed PreSync hook reaches a terminal state while existing ready replicas continue
serving.

## Metrics

Monitor at least:

- `run_queue_depth`, active Runs, and oldest queued age;
- `run_sequence_allocations_total` by outcome;
- `webhook_delivery_intake_total` by created or deduplicated outcome;
- `connected_device_event_evaluation_claims_total` and
  `connected_device_rule_effect_outcomes_total`;
- `user_event_delivery_claims_total` and `user_event_delivery_retries_total`;
- routed-command request count, duration, and missing-owner count;
- `routed_socket_close_total` by outcome;
- maintenance lock renewal and confirmed-loss counters;
- cross-pod delivery count and duration by outcome;
- lease contention and recovery;
- API readiness and Redis/PostgreSQL availability;
- WebSocket connection count and user-event cursor lag.

Scale workers only after queue depth and lag measurements establish a safe concurrency policy.

## Troubleshooting

**Startup rejects the configuration**

Read every reported path. Distributed mode intentionally rejects SQLite, memory queues, local
routing, local rate limiting, direct user events, inline workers, interrupted in-memory cleanup,
unlocked maintenance, and local Docker runtime execution.

**API is live but not ready**

Inspect `/health/ready`. PostgreSQL, Redis, object storage, or the distributed
delivery subscriber may be unavailable, or the process may be draining.

**BullMQ reports a missing job after Redis state loss**

An in-flight worker can finish its durable Run after Redis has erased the original queue
job. BullMQ can then report `Missing key for job ... moveToFinished` while settling that
old delivery. Inspect the persisted Run, events and retrieval attempts to establish the
outcome. Let ordinary PostgreSQL recovery and terminal-state checks govern redelivery;
do not repeat a provider request merely to silence a lost queue settlement error.

**A device or runner is connected but a command has no owner**

Confirm the socket renewed its ownership TTL and that every API uses a unique stable instance ID.
Reconnect the client after a pod replacement. Do not manually copy ownership records.

**A command reports `outcome_unknown`**

The owner may have died after delivery but before acknowledgement. Inspect the target system and
the durable invocation audit before deciding whether a human-authorized retry is safe.

Scheduled email and account-recovery email can use the same status when the provider may have
accepted a message but the acknowledgement was lost. Inspect the provider before explicitly
retrying; GAIA will not automatically risk duplicate email.

**A one-time security flow reports that authority is no longer active**

Another request may have consumed or changed the artifact first. Restart the authentication,
enrollment, OAuth, or recovery flow. Do not retry the same token across pods.

**Provider refresh callers wait and then retry**

One pod owns the database refresh lease. Brief waits are expected. Persistent waits indicate a
slow provider or an abandoned lease; expired leases are recoverable without deleting Redis keys.

**Migration validation fails**

Run the migration command or Helm Job against the same PostgreSQL database, then restart the
`validate` pods. Never bypass validation during a mixed-version rollout.
