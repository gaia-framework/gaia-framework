# GAIA Workflows architecture proposal

Design for discussion · December 6, 2026 · Framework Watchers base `b45248b`

## Product and runtime choice

A GAIA workflow is a published, repeatable process with typed inputs, named steps and an inspectable execution history. A user can draw it in React, write its definition through the SDK or API, or ask GAIA to draft it in chat. Each route can open and edit the others' work. The same published version can run on any enabled execution backend.

| Execution choice | Orchestration authority | What the operator supplies | What the user gets |
| --- | --- | --- | --- |
| Native, default | GAIA's SQL-backed worker | Existing GAIA deployment with persistent SQLite or PostgreSQL. Redis follows the GAIA profile. | Designer, SDK/API, AI authoring, MCP, approvals and GAIA execution history |
| Temporal Self-Hosted | Operator's Temporal service | Temporal service, its supported persistence, namespace and GAIA application workers | Same GAIA features and contracts |
| Temporal Cloud | Managed Temporal namespace | Temporal Cloud subscription, connectivity, credentials and GAIA application workers | Same GAIA features and contracts |

Native adds no orchestration service fee. Self-hosting incurs infrastructure and operating costs. Cloud incurs Temporal service charges. Model calls, integrations and GAIA compute retain their usual costs across deployments. [Temporal server license](https://github.com/temporalio/temporal/blob/main/LICENSE) · [Cloud pricing](https://temporal.io/pricing) · [Temporal service and application workers](https://docs.temporal.io/self-hosted-guide/small-deployment)

**Proposed meaning of user choice.** The operator enables named profiles and picks a default. A single-profile install needs no picker. On an install that exposes multiple profiles, an authorized owner can choose one for a manual execution or a trigger binding. Admission records the resolved profile, its immutable deployment identity and the interpreter version. An operator can change a default, rotate credentials or drain a profile while existing executions finish on their original service. An unavailable profile leaves an admitted execution visibly pending or in need of attention. Switching services mid-execution could repeat a write. Environment addresses, namespaces, credentials and runtime IDs stay outside portable workflow definitions and templates.

## What GAIA already owns

| Current code | Design consequence |
| --- | --- |
| A conversational Run owns its conversation, model execution, checkpoint, approval batch, events, cancellation and result. Watcher child admission can reattach to an existing queued Run. The Run type already includes an engine label. | Create a separate workflow execution aggregate. Add an idempotent workflow-child entry point to the Run application service and a provenance link. A flow with three AI steps can yield three ordinary GAIA Runs. [Run admission](../../packages/backend-core/src/core/application/services/runs/RunAppServiceImpl.ts) · [Runs](../docs/core-concepts/runs.md) |
| Generic `execution_runs` serves consumers such as webhooks, with idempotent creation, processing claims and an unscoped lookup contract. The document named `workflow-runs.md` describes workspace execution. | Leave their existing responsibilities intact. Give authored workflows owner-scoped definitions, step occurrences, waits and history. Link to a workspace or a webhook delivery when one participates. [Execution service](../../packages/backend-core/src/modules/executions/application/services/ExecutionRunAppService.ts) · [Workspace execution](../docs/core-concepts/workflow-runs.md) |
| Watchers persist observations and settle decisions transactionally. Today a claim for successful delivery carries a check ID and summary. Superfluous evidence expires. The Watchers management surface also lists native device rules. | Extend the committed match boundary with bounded structured evidence. Use separate source identities for Watcher matches and admitted device events. [Watcher settlement and delivery](../../packages/backend-core/src/modules/watchers/infrastructure/persistence/KnexWatcherRepository.ts) · [Evidence comparison](../../packages/backend-core/src/modules/watchers/infrastructure/execution/WatcherEvidence.ts) · [Management projection](../../packages/backend-core/src/modules/watchers/infrastructure/execution/WatcherManagementService.ts) |
| Scheduled tasks compute occurrences, wake near a due time and reconcile against SQL. Devices already admit events and evaluate rules under controlled execution. Webhooks already verify and deduplicate supported deliveries. | Reuse the schedule calculation, authenticated source events, device action routing and existing worker placement. Keep each source responsible for the facts it can establish. [Scheduler](../docs/architecture/tasks.md) · [Device intake](../../packages/backend-core/src/modules/devices/application/services/ConnectedDeviceEventIngestionService.ts) · [Webhooks](../docs/core-concepts/webhooks.md) |
| Run tool approvals bind provider calls and arguments. Watchers execute a restricted observation directly. Personal MCP calls carry mandatory, exact-argument approval. A deployment-wide function listing is broader than a user's executable catalog. | Introduce a core-owned application entry point for an exact GAIA invocation, including policy and receipts. Reuse the existing resolver, executor and approval rules. Keep provider-hosted capabilities on routes that can execute them. [Watcher runtime](../../packages/backend-core/src/modules/watchers/infrastructure/execution/GaiaWatcherRuntime.ts) · [Tool registry](../../packages/backend-core/src/core/infrastructure/ai/tools/registry/ToolRegistry.ts) · [MCP policy](../../packages/backend-core/src/core/infrastructure/ai/tools/implementations/mcp/userMcpFunctions.ts) |

## Bounded context and execution boundary

Add `packages/backend-core/src/modules/workflows`. Start with one bounded context in the existing backend package. The framework already distinguishes domain and application code from composition, transport and persistence. Keep the Temporal SDK optional and load its adapter at the composition edge only for configured profiles. Qualify its native binaries and workflow bundle in the GAIA worker images. [Backend architecture](../docs/architecture/backend-architecture.md) · [Repository conventions](../../AGENTS.md)

| Owner | Responsibilities |
| --- | --- |
| `workflows/domain` | Definition and revision invariants, node and edge types, binding and execution lifecycle, pure graph validation and transitions. The versioned interpreter takes a pinned plan plus an outcome and returns the next command or terminal result. It performs no I/O. |
| `workflows/application` | Save and validate drafts, publish, bind triggers, admit executions, resolve runtime choice, submit cancellation and decisions, authorize reads, and project histories. Ports cover repositories, execution runtime, and the GAIA operations needed by supported steps. |
| `workflows/infrastructure` | Knex repositories and migrations, native coordinator, Temporal client/workflow bundle/Activities, GAIA capability adapters, HTTP/OpenAPI and chat-tool adapters. Provide in-memory wakeups and BullMQ wakeups. |
| Core and other modules | Core owns model Runs and tool invocation/approval. Devices own action and event authority. Integrations own accounts and credentials. Watchers own match decisions. Workflows calls their public application services or narrow ports. Cross-context interfaces used by core belong in dependency-light `shared`. |
| Root infrastructure and config | Inversify registration, v1 routes, migration discovery, extension registration, typed runtime profiles, process roles, health, worker bootstrap and graceful shutdown. The API and workers load the same authorized tool, model and extension registrations. |

```mermaid
flowchart TD
  UI[React and native clients] --> A[Workflow application services]
  SDK[SDK and REST API] --> A
  Chat[GAIA authoring tools] --> A
  Sources[Watcher matches, schedules, device events, webhooks] --> Admit[Idempotent admission]
  A --> Admit
  A --> DB[(Definitions, versions, executions and receipts)]
  Admit --> DB
  Admit --> N[Native SQL coordinator]
  Admit --> T[Temporal adapter for self-hosted or Cloud]
  N --> O[GAIA step operations]
  T --> O
  O --> C[Runs, tools, approvals, devices and notifications]
  O --> DB
```

The runtime port supports starting or recovering a GAIA execution ID, delivering a typed signal with a stable command ID, and requesting cancellation. Add a runtime inspection operation for repair and health. User history always comes from the GAIA execution read model. Each adapter uses the same graph semantics and operation identities. Exactly one adapter owns orchestration progress for the life of an execution.

## Definition, publication and authoring

Use portable versioned JSON with `schemaVersion`, stable node and edge IDs, typed input and output contracts, an entry, named outcome ports, node policies and explicit value mappings. Keep canvas positions and collapsible groups in a separate presentation field keyed by node ID. Store an editable draft, including incomplete graphs. Publish an immutable graph, presentation snapshot, semantic hash and interpreter ABI. A layout edit must round-trip without changing runtime behavior. Restoring an old version creates a new draft. Publishing never edits executions already in flight.

Use a restricted, typed expression tree for literals, input and prior-output references, field selection, comparisons and logical operators. Define boolean, number, missing and explicit null behavior identically across runtimes. Distinguish text, structured JSON, owned media/evidence references and sensitive references. Validate an output where a downstream mapping needs a particular shape. A regular extension can still return plain text. Private values stay out of templates and generated previews. Programmatic authoring can build the same objects with typed SDK helpers and export ordinary JSON.

For example, this proposed node fragment is what the designer or the SDK would save for a repository-bound PR read. The account slot resolves to a previously authorized connection for this installation. The editor can show that the repo stays fixed and the PR number comes from the trigger.

```json
{
  "id": "read-pr",
  "kind": "tool",
  "function": { "kind": "registered", "name": "get_pull_request" },
  "accountSlot": "review-repo-account",
  "arguments": {
    "owner": { "literal": "example-org" },
    "repo": { "literal": "example-repo" },
    "pull_request_number": { "from": "input", "path": ["number"] }
  }
}
```

In this example the subsequent edge selects `read-pr`'s success port. The review node can reference its recorded output by node ID and field path. Each node resolves an account slot through a server-owned, access-checked binding. Persist that mapping for the installed workflow and include its identity in the approved target. Export the slot name and required capability, then ask the importing owner to bind a connection they control.

| Graph feature | Proposed behavior |
| --- | --- |
| Tool or device action | Invoke one specific allowed capability with resolved inputs. Bind connection/account, server/function or device/action as appropriate. Check the current schema and policy at dispatch. Permit stronger review on an individual node. |
| Agent Run | Select an assistant or provider-qualified model and an allowed set of GAIA functions. Resolve and snapshot model and conversation settings once. Consume a bounded validated result or owned artifact reference. |
| Conditions and transforms | Deterministic typed mappings and named branches. In the initial graph each branch is exclusive. A merge continues once from the chosen path. |
| Human decision and timer | Persist a named decision or deadline with defined approve, reject or timeout paths. Support server-side resumption after the client closes. A business decision grants precisely the flow transition it describes. |
| Output | Finish quietly with a reason, return structured values or media, or invoke a registered GAIA delivery operation. Preserve an addressable receipt for notifications and effects. |
| Further control flow | Add explicit bounded `forEach`, parallel split/join and pinned subworkflow calls behind a new interpreter capability. Give each occurrence a deterministic branch/iteration identity, define all/any and failure/cancellation behavior, bound fan-out and depth, and reject recursive publication cycles. Expose a node only after both adapters pass its conformance cases. |

The first executable profile is an acyclic graph with exclusive branches, durable waits, tools, Runs and terminal outcomes. At publish, check unique IDs, supported schema and node versions, a valid entry, reachability, terminal paths, edge cardinality, types on every reachable path, referential scope, grants, model capability, and quotas for size, duration, retries and fan-out. Return errors at stable node IDs and field paths, so every authoring surface can highlight the same field. At execution, validate actual values, resource access and live capability again.

## Triggers and admission

A binding belongs to an owner and an optional authorized project, names an immutable published version, maps source evidence to workflow input, and carries a runtime profile choice or deployment default. Editing or resuming a binding creates a new activation generation. Publishing a version can offer an explicit diff and “use this version for this trigger”. This keeps unattended automations on the version the owner enabled. Manual starts can default to the latest published version. Persist every resolved choice on first admission.

| Source | Durable identity and delivery behavior |
| --- | --- |
| Manual, API or chat | Require a client-generated idempotency key for a start. Scope it to the authenticated owner, workflow and operation. Store a canonical request hash. Repeating the key and same submitted request returns the original execution even after a new publication or default-profile change. Different input or explicit version with the same key returns a conflict. |
| Watcher match | Capture the final qualifying decision at the winning check settlement. Carry owner, Watcher ID, check ID, revision, times, expiry and a minimal typed match or owned evidence reference. A quiet first baseline, suppressed repeat, gap or expired input admits zero. A completed once-only Watcher can finish delivery of its winning check. Keep existing notification and follow-up Run deliveries independently recoverable. |
| Schedule | Reuse GAIA's schedule parser, timezone rules and wakeup/reconciliation machinery. Own a workflow occurrence keyed by binding and scheduled UTC instant. Retain the IANA zone and test both DST transitions. Default to one latest due occurrence after downtime with the missed interval recorded. Offer explicit bounded catch-up when needed. |
| Device event | Consume the device module's durably admitted event for the owned device, advertised event and optional stream. Deduplicate by device and event ID, honor TTL, and validate discovery at binding and use. A raw reading can start a workflow directly. A workflow relying on a Watcher's judgment subscribes to its later match. Native device rules continue to own simple event-to-action behavior. |
| Webhook | Use the provider's verified, replay-protected delivery mapped to an authorized installation/resource. Admit from the existing durable delivery ID. An owner-created incoming webhook, if exposed, gets a scoped ingress credential, validation, size limits and a replay key. |

Use producer-owned committed records as outboxes where their data and retention support replay. Extend the Watcher transaction with a structured match record when required. For a new subscription record the source high-water mark at activation, then consume strictly newer facts in source commit order. Use a stable per-source sequence where no ordered cursor exists. Keep a bounded batch per pass. In one GAIA SQL transaction lock the binding generation, validate it is active and the evidence is eligible, insert or recover the admission, append its start intent, and advance the cursor. Commit explicit skips and gaps too. A lost wakeup only delays the scan. Disabling blocks fresh admissions and leaves admitted executions individually addressable. A new generation starts at its own high-water mark. Source retention that overtakes a cursor produces a visible gap requiring an explicit recovery choice.

For the Watcher source, allocate the next sequence while holding its per-Watcher row lock through commit. Write the typed fact and increment the high-water mark in that transaction. Activation reads the boundary under the same ordering. Database-generated IDs allocated before commit can become visible out of order, which would skip a late commit. For a source lacking that boundary, introduce a small producer-owned journal with a transactionally locked per-source counter, or track each outstanding delivery by key. Where the binding specifies per-item fan-out, settle the bounded batch of admissions and cursor together, or persist a resumable item cursor first.

For collection matches default to one execution per check with a bounded list of **qualifying** items. Offer one execution per item only for bindings that explicitly request it and supply a stable item ID. For the latter, enforce a unique key across binding generation, check and item. An evaluator may approve one of several additions. It must return IDs validated against the source candidates, or the binding must declare a deterministic all-additions rule. A prose-only match can feed a summary-only workflow. For a workflow that needs a PR number, missing typed evidence is a delivery error. Retain just the required mapped fields at settlement, before superseded Watcher evidence is pruned.

## Persistence and concurrency

Use module-owned Knex migrations and the repository's portable timestamp, UUID and serialized-JSON conventions. Keep indexed lifecycle, ownership, clock and identity columns relational. Use JSON for versioned graphs, mappings and bounded typed values. The logical records below are the proposed initial schema. Fold a dispatch intent into an existing durable row when that row can be claimed, retried and inspected with the same guarantees.

| Table | Important columns and constraints |
| --- | --- |
| `workflows` | `id`, `userId`, optional `projectId`, name, lifecycle, draft graph and layout, draft revision/ETag, current published version ID, timestamps. Index owner/project and update time. Optimistic compare-and-swap protects edits from the designer and AI. |
| `workflow_versions` | ID, workflow ID, revision number, graph, layout, schema/interpreter version, semantic hash, publisher, publication time. Unique (workflow, revision). A composite relationship or transactional invariant ensures pointers and bindings reference a version of the same workflow. |
| `workflow_bindings` | Binding ID and generation, owning workflow/version, owner/scope, source kind/ID, projection, activation status, cursor, chosen profile, optional schedule, timezone and next UTC due time. Unique (binding, generation). Index source/status and schedule due time. Preserve generation metadata referenced by executions. |
| `workflow_executions` | GAIA execution ID, owner/scope, workflow/version, provenance, non-null admission key, request hash, input/output or references, pinned runtime profile and interpreter, external execution identity, status/reason, deadline, cancel request, event sequence, timestamps. Unique (owner, workflow, admission key). Index owner/status/time, version, source correlation and runtime/drain state. This row is the admission receipt. |
| `workflow_steps` | Stable occurrence ID, execution/node ID, branch or iteration path, state, input/output refs, policy snapshot, wait kind and correlation, due time, fence, lease expiry, operation key, effect phase and child Run/invocation/approval IDs. Unique (execution, node, occurrence path) and unique logical operation key. Index due state, live waits, child identity. |
| `workflow_step_attempts` | Occurrence ID, attempt number, timing, worker, sanitized failure, retry reason and receipt/reference. Unique (occurrence, attempt). The operation key survives attempts. The owning GAIA capability retains its authoritative provider receipt. |
| `workflow_commands` | ID, execution, kind, deduplication key and hash, target wait/occurrence, payload reference, state, available time, attempts, lease/fence and acknowledgement. Unique (execution, command key). Index pending due time. Durable bridge for start, cancel, signals and reconciliation across SQL and either adapter. A human decision carries the actor, time and expected wait generation. |
| `workflow_events` | Execution, monotonic sequence, stable event key, kind, occurrence, timestamp and redacted display payload. Unique (execution, sequence) and (execution, event key). Provides cursor pagination, SSE replay and projection repair. |

Use non-null normalized admission/occurrence keys on both databases. Scope repository reads and mutations by authenticated owner. Enforce foreign keys, retain versions referenced by active executions, archive definitions by default and prune terminal details in bounded maintenance batches. Keep compact admission/effect tombstones for at least the documented maximum redelivery window, including backup/restore and runtime outages. Drop or explicitly classify expired deliveries outside that window. Clean up on owner/project deletion through the owning lifecycle, including artifact references. Implement a payload budget, redacted history view, restricted inspection and a retention policy for sensitive data across both GAIA and Temporal.

Two owning contexts also need durable changes. Watchers can store the match sequence, bounded typed projection and expiry on its check, plus the committed high-water mark on its Watcher. Core needs an exact tool operation keyed uniquely by owner and operation ID, carrying authorized scope, prepared target/argument digest, approval generation, actor/decision, dispatch claim and receipt. Use an operation record with optional linked approval and audit history. Keep existing Run checkpoint rows and their required provider correlation valid. Database constraints should allow one winning decision and one winning dispatch claim per prepared operation.

Store workflow resource-slot bindings with the installed version as server-managed references, separately from the portable graph. Updating one is a reviewed version change. Pin the resolved connection or resource identity on admission, load the current credential from the owning module when needed and stop on revocation. An account reconnect must verify the same external principal before reusing a previous authorization.

## Execution, effects and recovery

1. **Admit once.** In one transaction select the version and runtime, validate inputs and permissions, write the execution, first event and start intent. Native may also create the first runnable occurrence there. A duplicate key returns the durable receipt. The HTTP request can finish as soon as GAIA owns delivery.
2. **Advance deterministically.** The native worker claims due work in a short transaction and records a fresh fence/lease. PostgreSQL can use row locking with skipped locked rows. SQLite uses a guarded update and bounded busy retry. Use the database time convention and an explicit ordering for simultaneous events. Never hold the transaction across external I/O.
3. **Invoke an effect.** First persist the resolved target, canonical argument hash, required approval and stable operation ID. Invoke the owning GAIA service and persist its receipt. Commit the step transition, event and next work atomically under the current fence. A stale worker cannot advance the graph. A fence alone cannot stop a request a remote service already accepted.
4. **Wait without occupying a worker.** Persist the wait correlation and generation, timeout and outcome routes. Child Run settlement, approval, timer or signal awakens the execution. Check already-committed results when registering a wait and during reconciliation to close the early-arrival race. A duplicate, stale or mismatched signal cannot authorize a new action.
5. **Recover by evidence.** Retry transient calls using a bounded policy and one budget across layers. Recover child Runs by stable identity. Recover effects through provider idempotency or a trustworthy receipt/read-back. An external write with an unknown outcome enters `needs_attention`. An authorized owner can record verified success/failure with evidence, abandon it, or explicitly start a separately identified new attempt at the action after reviewing duplication risk. A worker restart never automatically resends an ambiguous write.
6. **Cancel and inspect.** A cancel request prevents new work, signals owned children, releases waits and settles when outstanding work is accounted for. Display a completed or uncertain in-flight effect even if cancellation wins the race. An explicit rerun creates a new execution linked to the original. Model business rejection and quiet success as named outcomes. Show pending, running, waiting, cancelling, needs-attention and terminal states with actionable reasons.

Transport retries always reuse the logical operation key. If an owner deliberately repeats an uncertain action, allocate a new effect occurrence with a new operation ID and `supersedesOccurrenceId`, retain the original unresolved receipt, and prepare and approve the new action afresh. Reconciliation of the original can add evidence but can never dispatch its successor.

Native SQL owns durable workflow progress. Memory or BullMQ carries bounded, duplicate-tolerant wakeups. Sweep on startup and periodically for pending commands, expired leases, due timers, settled children and projected effects. Stop claiming on shutdown and let claims drain or expire. Use the repository's subagent admission and scheduling code as precedents. [Subagent architecture](../docs/architecture/subagent-execution.md) · [Worker placement](../docs/deployment/multi-instance.md)

### GAIA capabilities and approvals

- **Agent steps.** Extend Run admission with a workflow origin and idempotent child key. The key identifies the node occurrence in the owner scope and repairs a partially created Run. Use a scoped execution conversation with explicit history policy and attached input/artifact refs. Pin resolved assistant/model instructions and allowed tools for the child. Enforce live grants, model modality, structured output, checkpoint, approval and budget capabilities for the actual route, including external providers. Validate structured results and distinguish provider unavailability, refused output, truncation and a valid empty finding. Child approval, budget and recovery states link from the workflow. [Child admission precedent](../../packages/backend-core/src/core/application/services/runs/RunAppServiceImpl.ts) · [Provider capabilities](../docs/core-concepts/long-running-runs.md#provider-capabilities)
- **Fixed tool steps.** Add a core application operation to prepare, authorize, invoke and inspect one registered function with exact validated arguments, optional stronger review and a stable invocation ID. Factor shared approval/effect policy out of the Run-specific path where necessary. Keep checkpoint/provider continuation on the chat Run. For a direct operation, store its own approval subject and receipt linked to the occurrence. Present scope, account, recipient, exact arguments and expiry. A changed argument, target, credential grant, schema or wait generation invalidates the old authorization. Prompt rewriting has no role in choosing arguments after approval. [Approval claim implementation](../../packages/backend-core/src/core/infrastructure/persistence/dao/knex/KnexRunApprovalDao.ts) · [MCP](../docs/core-concepts/mcp.md)
- **Human decisions.** “Release this draft report” can be a workflow decision. “Post this line comment to this repo” authorizes a concrete invocation with a canonical argument hash. Expose the owning approval once, and consume its recorded outcome. A generic approval, AI tool call or signal cannot stand in for that authorization.
- **Catalogs and extension authors.** Resolve allowed functions for the authenticated user, conversation/project and selected account. A shared MCP registration and a personal MCP wrapper can require different discovery and approval. Bind the server, connection, remote tool and reviewed schema. Discover device events, streams and actions from the device. Keep built-in, shared MCP, personal MCP, app extensions and provider-hosted tools distinguishable in the picker. An ordinary tool registration is enough to appear wherever authorized. Optional output schemas or an idempotency/reconciliation adapter improve mapping and recovery. Existing unknown effect semantics use conservative retry rules. [Tool resolver](../../packages/backend-core/src/core/infrastructure/ai/tools/registry/ToolRegistry.ts) · [Device actions](../../packages/backend-core/src/modules/devices/infrastructure/services/SharedConnectedDeviceRuleActionInvoker.ts)
- **Authority.** Derive owner server-side and resolve project/conversation membership through GAIA. Publication makes a version executable in its authorized scope. Creation of a durable automatic binding is a separate authorized write. Check resource access at publication, trigger setup, admission, action execution and resumption. Check current authority even when arguments and settings were previously frozen. Treat external content and model output as data. Keep background scopes and budgets explicit, including limits on recursive workflow authoring/starts from agent nodes. [Context resolution](../../packages/backend-core/src/core/application/services/projects/ContextScopeResolverImpl.ts)

### Temporal adapter

Use one versioned TypeScript Workflow interpreter for both connection configurations. Set the Temporal Workflow ID from the GAIA execution ID in the pinned namespace. Start with explicit duplicate/conflict and reuse policies. Recover an already-started execution or its known terminal result under the same identity. Persist the GAIA admission before calling Temporal. A timeout after start, or Temporal history aging out, must never by itself authorize a fresh start. Retain GAIA's receipt independently. A missing remote execution after an ambiguous start outside the reconciliation window requires attention.

The Workflow schedules Activities and durable timers and consumes signals. SQL, external I/O, Run admission, tools and approval lookups execute through Activities. Pass immutable version references, operation IDs, outcome codes and small routing values. Load an immutable plan via a recorded Activity or use a sanitized control graph with a pinned hash. Resolve sensitive predicates inside GAIA and return their recorded branch outcome. Protect sensitive payloads where required and keep prompts, credentials, large outputs and personal identifiers out of Temporal history, memo, search attributes and errors. Never require browser or SDK users to access a Temporal namespace.

Temporal history owns progress. Idempotent Activities update GAIA's step/attempt display and receipts using stable occurrence/event keys. A finalization Activity and a reconciler repair missing terminal projections, including cancellation or termination. While the remote service is unreachable expose the last confirmed state and pending commands. Native due scans select only native executions. A decision arrives via an authenticated GAIA command and remains discoverable until delivered. Deduplicate signal IDs inside the Workflow. Use explicit Activity retry policies, heartbeats and cancellation handling consistent with effect safety. A retried Activity must inspect its existing operation receipt.

Version the graph separately from the interpreter and deployed worker code. Replay recorded histories before a worker upgrade, route/drain old interpreters until their executions finish, cap history growth and use Continue-As-New when a long execution needs it. Carry pending decisions, deduplication state or durable references across the chain. Keep the GAIA execution ID stable across Temporal Run IDs. Use namespace-scoped TLS and API key or mTLS credentials for Cloud. Test namespace connectivity and worker availability independently. [Workflow replay](https://docs.temporal.io/workflows) · [Activity retries](https://docs.temporal.io/encyclopedia/retry-policies) · [Worker versioning and payload references](https://docs.temporal.io/best-practices/worker) · [Cloud authentication](https://docs.temporal.io/cloud/certificates) · [TypeScript replay testing](https://docs.temporal.io/develop/typescript/best-practices/testing-suite)

## Public HTTP, SDK and chat contracts

Mount the following proposed resources under GAIA's configured v1 API base. Use the same application use cases for REST, chat and trusted server callers. SDK authoring can submit a plain definition or construct one with a typed helper. GAIA executes a validated published version. A developer can register a custom implementation through the existing trusted extension mechanism when a step needs code.

| Resource | Proposed operations |
| --- | --- |
| `/workflows`, `/workflows/{id}` | `POST` creates a private draft and returns 201 and Location. `GET` lists or reads owned definitions. `PATCH` edits metadata or archives under a precondition. Archive stops new admissions and preserves active execution history. |
| `/workflows/{id}/draft` | `GET` returns the editable graph and ETag. `PUT` replaces it using `If-Match`. Preserve stable node IDs. Enforce compatible schema versions to protect newer nodes from older editors. |
| `/workflows/{id}/validations` | `POST` validates a draft or supplied candidate with no side effects. Return 200 with `valid`, diagnostics, node/field pointers and policy requirements. The publish operation enforces the same checks. |
| `/workflows/{id}/versions`, `/workflows/{id}/versions/{version}` | `POST` publishes the specified draft revision, returning 201 and Location. Require an expected draft revision and retry key. `GET` lists revisions or reads an immutable snapshot. A version diff can be computed from these snapshots. |
| `/workflows/{id}/bindings`, `/workflows/{id}/bindings/{bindingId}` | `POST/GET` to register/list, `GET/PATCH` to inspect, pause or activate a replacement generation. `DELETE` retires the binding while preserving history. Return the bound version, source, state, cursor/gap summary and runtime policy. |
| `/workflows/{id}/executions`, `/workflow-executions` | `POST` on the first route accepts a version selector, typed input, optional allowed runtime profile and `Idempotency-Key`. Return 202, a stable execution resource and Location. A successful duplicate returns the original receipt. `GET` on either collection supports cursor pagination and status/time filters. |
| `/workflow-executions/{id}`, `/steps`, `/events` beneath it | `GET` summary, step occurrences and a paged ordered event log. The events resource also serves SSE with `text/event-stream`, sequence IDs and reconnect via `Last-Event-ID` or `after`. Page includes high-water and next cursor. Return a specific expired-cursor response and snapshot recovery link after retention. |
| `/workflow-executions/{id}/cancellations`, `/signals`, `/resolutions` beneath the execution | `POST` a retry-safe command, returning its ID, accepted status and target execution. Cancellation is idempotent. Only an outstanding, matching wait can accept its typed signal. Resolutions require an authorized actor and evidence for uncertain outcomes. Core-owned approvals use the owning approval endpoint/deep link. |
| `/tool-operations/{id}/approval`, `/tool-operations/{id}/approval/decisions` | Proposed core-owned endpoints for an exact invocation outside a conversational Run. `GET` reads the authorized pending/resolved subject and reviewed argument preview. `POST` records approve or reject with the expected generation and a retry key. Return the winning decision on duplicate, 409 on a competing terminal decision, and owner-scoped 404 on a miss. The waiting step and pending notification carry this link. For an agent Run link to its existing Run approval endpoints. |
| `/workflow-capabilities` | `GET` returns supported schema/node versions, permitted runtime profiles and scoped, paginated capability descriptors or discovery handles for the selected context. Expose configuration schema and policy hints. Execution always verifies the real grant and current contract. |

This synthetic example assumes GAIA is mounted at `/api/v1`.

```http
POST /api/v1/workflows/wf_pr_review/executions
Idempotency-Key: review-42-01
Content-Type: application/json

{"version":3,"input":{"number":42},"runtimeProfile":"native"}
```

```http
HTTP/1.1 202 Accepted
Location: /api/v1/workflow-executions/ex_review_42
Content-Type: application/json

{"execution":{"id":"ex_review_42","workflowId":"wf_pr_review","version":3,"status":"pending","runtimeProfile":"native"}}
```

Use the platform auth middleware and document supported credential scopes for reads, edits, starts and decisions. Use 400 for malformed requests, 401 for missing authentication, 403 for an unavailable operation in an otherwise accessible scope, owner-scoped 404 for inaccessible objects, 409 for competing state or key reuse with different input, 412 for a stale ETag, 422 for semantic invalidity and 429 for limits. A successfully admitted execution stays queryable through worker or service outages. Distinguish a permanently invalid version/profile from a temporarily unavailable service. Preflight cross-owner and wrong-project calls at every nested route. Define sorting, limits, UTC serialization, null fields, SSE framing and error examples before implementing a controller.

Place request validators, wire examples and `*.openapi.ts` beside the HTTP adapter. Update router composition, route coverage and generated documents. Implement `WorkflowsClient` in `core-sdk` and expose it through browser and Node. Use the repo's API contract review workflow for wire changes and validate packed SDKs and compatibility. The existing user event stream covers conversation and notification families. Link notifications to the workflow execution and read timeline events from the execution's own cursor. [Watchers HTTP contract](../../packages/backend-core/src/modules/watchers/infrastructure/api/WatchersRouter.openapi.ts) · [SDK precedent](../../packages/core-sdk/src/clients/WatchersClient.ts) · [API generation](../docs/guides/openapi-generation.md)

For chat, expose `create_workflow` and `update_workflow` as draft writes, plus get/list, validation and execution inspection. Offer separate tools for publication, binding activation, start and cancellation through the same mutation policies as the UI. A chat-created draft returns its workflow ID, revision, diagnostics and a link to the designer. When asked to change a live automation, show the exact version/binding change and effects at the applicable approval boundary. A dry validation never calls tools, sends messages or creates paid model Runs. Label an explicit real test execution and apply normal budgets and approval rules.

## Clients and extension projects

| Surface | Delivery |
| --- | --- |
| React first | Add a dedicated Workflows route to `apps/frontend`. Build list, new/edit draft, validation, version comparison, publish, bindings and manual run input. Use a canvas adapter around React Flow alongside a keyboard-operable outline editor. Keep graph layout independent of execution. The execution page shows source evidence, version, progress, attempts, mapped inputs, child Runs, pending decisions, safe controls and terminal receipts. Reopen by URL after refresh or sign-in. [Existing React surface](../../apps/frontend/src/pages/Watchers/WatchersPage.tsx) · [React Flow accessibility](https://reactflow.dev/learn/advanced-use/accessibility) |
| Windows | Extend Gaia.Sdk and its generated HTTP surface. Implement a WinUI page, native step/binding editor and execution details. Wire scoped deep links to approvals, Watcher checks and Runs. Exercise packaged sign-in and navigation on Windows. [Windows Watcher changes](https://github.com/gaia-framework/gaia-windows/pull/21) |
| Android | Add Retrofit DTOs, data repository, domain models and lifecycle-aware Compose screens for phone and tablet. Test native authoring, manual and triggered executions, background/resume, notifications and reconnection. [Android Watcher changes](https://github.com/gaia-framework/gaia-android/pull/17) |
| iOS | Add Workflows to the operation generator's public tags, extend GaiaSDK and build SwiftUI views for iPhone and iPad. Validate Xcode builds, Simulator and deep links on the Mac against the same backend contract. [iOS Watcher changes](https://github.com/gaia-framework/gaia-ios/pull/23) |
| Example app and device runtime | Demonstrate the existing inventory extension as an ordinary workflow action. Use the Pi's advertised sensor stream for an event-driven workflow. Verify action discovery and receipts with existing protocol fields. Change firmware/protocol only if an actual missing capability requires it. [Example app](https://github.com/gaia-framework/gaia-example-app/pull/10) · [Device runtime](https://github.com/gaia-framework/gaia-device-runtimes/pull/13) |

The native acceptance target includes creating, editing, validating, publishing, binding, running, inspecting, deciding and cancelling. A native outline/step form supports the same graph and outcomes on a phone. Preserve untouched layout metadata when saving from another client. Older clients must either round-trip unknown nodes losslessly or open the definition read-only. Notification links contain opaque resource IDs, resolve through the signed-in server and recheck authorization.

The latest Watcher UI provides scalar schema fields, required/optional labels, enum choices and a JSON editor for complex arguments. Reuse the field behavior for literal values. Add a workflow-specific input mode for mapping a field from an upstream node, displaying its source and type, and showing where a mapping error occurs. Feed these editors from the scoped workflow capability catalog. [React argument editor](../../apps/frontend/src/pages/Watchers/WatcherArguments.tsx)

## Deployment and operations

| GAIA profile | Native host | Temporal host |
| --- | --- | --- |
| Standalone, Redis off, memory queues | Combined process, persistent SQLite file or PostgreSQL, inline wakeups plus startup and periodic SQL recovery | Same GAIA profile. A configured GAIA Temporal worker can run with the combined host and poll its namespace. |
| Standalone, Redis on, memory queues | Same inline workflow host. Redis enablement alone does not move work to another process. | Same placement rule, GAIA connections and namespace configured separately. |
| Standalone, Redis plus BullMQ | Dedicated workflow worker with access to the same persistent SQL and GAIA registrations. Qualify topology and SQLite file access on the same supported host where applicable. | Dedicated GAIA workflow worker polls Temporal and can use the existing GAIA Run worker for child Runs. |
| Distributed | Enforce existing PostgreSQL, Redis, BullMQ, routing and durable event requirements. API replicas admit and stream. Dedicated workers claim and fence work. | Preserve distributed GAIA prerequisites. GAIA application workers poll Temporal, use shared GAIA services and route device/workspace calls through the owning replica. |

An in-memory SQLite database is suitable for ephemeral tests. Acceptance for recovery uses a persistent file or PostgreSQL. Add validated workflow feature/default-profile configuration, worker role membership, profile-specific connection secrets, concurrency and budget limits, health and telemetry. Include API/worker parity, container images, Compose/Helm examples, graceful shutdown, supported migration order, retention and backups in the deployment work. A failing optional Temporal profile should be visible without taking down unrelated healthy native workflows. A misconfigured mandatory distributed dependency should follow GAIA's existing startup rejection. [Deployment rules](../docs/deployment/multi-instance.md) · [Watcher host](../../packages/backend-core/src/modules/watchers/infrastructure/workers/startWatcherWorkerHost.ts)

Instrument admission-to-start lag, due-work age, stale leases, trigger gaps, duplicate suppression, pending approval age, unknown outcomes, projection lag, runtime availability, child Run links and completion latency. Use low-cardinality metric labels and scoped correlation IDs in traces. Queue age and a synthetic end-to-end canary distinguish a healthy HTTP API from a worker that has stopped processing. Back up definitions, active executions, commands, effects and dependent artifacts consistently. Coordinate self-hosted Temporal persistence or Cloud recovery with GAIA, and reconcile receipts before re-enabling external writes after a restore.

## First vertical slice and release gates

**Author one PR-review workflow and run its published revision manually and from a real Watcher match.** Pin a connected GitHub account and repository. Map the qualifying item's `number` into `get_pull_request` and use its stable `id` for per-item deduplication. Read the relevant diff through authorized functions, start a scoped GAIA review Run and validate a bounded finding. Quiet completion needs no write. For a finding, preview a single exact line comment with owner, repo, PR number, commit SHA, file, line and body. After approval, recheck the reviewed head and write authority. Surface a stale head for review and link the provider receipt on success. Use an isolated test repository when exercising a real write. [Registered GitHub function schemas](../../packages/backend-core/src/core/infrastructure/ai/tools/implementations/github/schemas.ts)

| Milestone | Completion condition |
| --- | --- |
| 1. Contract and interpreter | Freeze a small graph vocabulary and examples for manual input, Watcher match, device event, approval, cancellation and ambiguous effects. Implement schema, pure transitions, scoped publication, migrations and conformance fixtures. Specify all three runtime profiles from the first contract. |
| 2. Native and React vertical slice | In standalone with persistent SQLite and no Redis, author, publish, run, decide and inspect the PR-review flow. Restart with a child Run or approval pending. Show the live authenticated editor and timeline in a **visible Codex browser** using separate local backend/Vite ports, an isolated database/account and a clean sign-in teardown. |
| 3. Integrations and authoring | Add typed Watcher match capture/admission, schedule/device/webhook bindings, exact tool and MCP invocation, full version/binding UI, Node/browser SDKs and chat create/edit/inspect. Demonstrate round trips from SDK to designer to chat. Qualify example inventory and the advertised Pi stream. |
| 4. Distributed and Temporal parity | Run the same fixture traces under native PostgreSQL/BullMQ, a real self-hosted Temporal service, and an authenticated Cloud namespace with GAIA workers. Qualify worker replacement, interrupted starts, network loss, cancellation and replay/upgrade. Mark each backend supported when its end-to-end results pass. |
| 5. Native clients and release | Deliver Windows, Android and iOS functional authoring/operations on the verified API. Exercise phone/tablet/desktop, older-client compatibility, notification routes and server capability discovery. Ship configuration and operations docs, OpenAPI artifacts and package Changesets with their owning changes. |
| 6. Additional graph features | Add bounded parallelism, iteration, subworkflows and portable import/export/templates as independently testable increments. Rebinding an imported version's accounts, resources and runtime is an explicit owner action. Extend the shared fixtures and every supported editor before enabling each feature. |

**Tests that determine production readiness**

- Run each portable definition through both adapters and compare observable branch selection, effect identities, decisions, terminal state and receipts. Allow different internal retry histories. Test real Temporal Self-Hosted and Cloud separately, including credential rotation, worker downtime and mixed-version replay. Confirm a native-only install starts and processes work with the optional Temporal integration absent.
- Kill a worker before dispatch, after remote acceptance, before receipt persistence and after settlement but before acknowledging the queue. Drop a wakeup, race two workers, expire a fence, and redeliver a start or signal. Demonstrate one successful supported external effect, or a visible ambiguous outcome that requires reconciliation.
- Race approve/reject/cancel/timeout, revoke an account or project after approval, change remote tool schema, switch defaults during an outage, and republish during an execution. Delayed callbacks must resolve against the original execution, occurrence and authorization. Verify personal MCP exact arguments and route-specific model capabilities.
- Test quiet baseline, identical replay, changed title with the same PR ID, two additions with one qualifying, two qualifying additions, edited binding, once-only match, expired device event and a missed cursor window. Verify no double trigger from a native device rule projected into the Watchers list. Test DST, offline catch-up, verified webhook redelivery and owner deletion.
- Hold one producer transaction open while another publishes and a binding is activated. Verify each eligible committed event is consumed once. Race two decisions on an exact tool operation and prove the rejected or stale one cannot execute. A deliberate repeat of an uncertain write must show two distinct operation histories.
- Run Knex migrations, competing claims, due-time ordering, restart and retention tests on both SQLite and PostgreSQL. Cover all four GAIA host profiles above. Prove backup/restore and retention cannot silently recreate an effect whose prior outcome is unknown.
- Exercise malformed graphs and data, payload size limits, sensitive data visibility, quotas, wrong-owner/project access, pagination and reconnect from an expired cursor. Verify actual HTTP responses and contract compatibility with `yarn openapi:generate`, `yarn openapi:check`, relevant package checks, SDK builds and packed SDK tests.
- In the visible React preview demonstrate empty state, valid and invalid drafts, conflicting saves, publish diff, a real waiting execution, approval, receipt, refresh, direct URL, keyboard operation and compact layout. Later run equivalent contract journeys on native platforms with the server offline temporarily and after sign-in.

## Branch coordination

Use the local `codex/workflows` branch in each of the six repositories. Initial bases on December 6 were Framework `8cfb310`, example app `423dc58`, device runtimes `3f87545`, Windows `005aea7`, Android `49b174b`, and iOS `a01116d`. Framework and example app Watchers use `feature/watchers`. The other four use `codex/watchers`. Work from the published Watcher heads and refresh during active implementation and before integration milestones. Leave unpublished Watcher edits in their owner's checkouts.

During planning four PRs advanced and their workflow branches fast-forwarded. The resulting heads are Framework `b45248b`, Windows `658b41b`, Android `0c898e0`, and iOS `65be5c8`. The example app and device runtime stayed at the initial heads.

After each Watcher PR merges, verify the final `origin/develop` in that repository. For squash/rebase merges, carry only Workflow-specific commits onto the integrated base, resolve against the final Watcher API, and inspect the diff against `develop`. Open the later Workflow draft PRs against `develop` in repositories with actual changes. [Framework Watcher PR](https://github.com/gaia-framework/gaia-framework/pull/69)
