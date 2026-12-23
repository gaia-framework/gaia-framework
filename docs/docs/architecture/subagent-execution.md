---
sidebar_position: 5
---

# Subagent execution architecture

Subagents are retained workers in the core execution context. They compose existing
Conversations and Runs rather than introducing a second model execution engine.
The [feature guide](../core-concepts/subagents.md) describes opt-in, tools, UI, API
operations and configuration. This page describes implementation ownership and
the invariants to preserve when changing it. See [Long-running Runs](../core-concepts/long-running-runs.md)
for checkpoint, context, execution-policy and recovery contracts.

## Identity and lifetime

| Resource | Responsibility | Lifetime |
| --- | --- | --- |
| Parent conversation | Owner-scoped home of retained workers | Across user tasks |
| Root/parent Run | Coordinates one task and its shared budget | Until completion, failure or cancellation; may suspend |
| Subagent | Stable name, worker identity and its own conversation | Open until explicitly closed |
| Admission | One assignment, requesting parent, captured configuration and FIFO sequence | Queued through settlement |
| Child Run | Executes one admitted assignment using the ordinary Run engine | Independent execution and approval state |

A reused worker retains its original attribution, but every new admission records
the **current** parent and root. Do not charge or cancel work using the worker's
originating parent when the assignment belongs to a later task. A completed child
leaves the worker open and idle; idle does not mean background inference is running.
Follow-ups require an active authorized parent in the same parent conversation.

## Layers and source map

Paths below are relative to `packages/backend-core/src`.

| Layer | Main locations | Ownership |
| --- | --- | --- |
| Domain | `core/domain/models/subagents`, `core/domain/services/subagents` | Worker/admission contracts, lifecycle and permitted tool scope |
| Ports | `core/domain/ports/repositories/subagents`, `core/domain/ports/services/runs/SubagentRunCoordinator.ts` | Persistence and Run coordination boundaries |
| Application | `core/application/services/subagents` | Resource authorization, admission, dispatch, progress, activity projection and settlement |
| Policy / mapping | `core/application/policies/subagents`, `core/application/mappers/subagents` | Effective limits/configuration and progress observations |
| Persistence adapters | `core/infrastructure/persistence/repositories/subagents` | Knex transactions, FIFO/outbox records, scheduling, usage settlement and recovery claims |
| HTTP adapters | `core/infrastructure/api/v1/{routers,controllers,requests}/subagents` | Authentication context, request validation, response/error translation and router-owned OpenAPI |
| Model tools | `core/infrastructure/ai/tools/implementations/subagents` | Parent coordination tools and child progress reporting |
| Composition | `infrastructure/workers/subagents/startSubagentDispatchHost.ts` | Dispatch process lifecycle and connection to Run workers |

`SubagentAppService` coordinates user/model operations. `SubagentDispatchService`
dispatches admitted work. `SubagentRunCoordinatorImpl` connects parent waiting and
child settlement to the Run lifecycle. `SubagentProgressService` and
`SubagentActivityReader` publish and project visible activity. These services use
ports; HTTP, model-provider and database adapters do not become workflow owners.

## Admission and dispatch

1. The transport validates the request and supplies the authenticated owner. The
   application checks the active parent, saved conversation/Assistant opt-in,
   client capability, deployment policy and provider support.
2. The application captures the assignment configuration. A saved specialist
   Assistant can select a model, instructions and a narrower tool selection.
   Worker history does not carry forward authority from an earlier assignment.
3. The repository atomically admits the assignment with its operation key, request
   hash, stable Run identity, lineage and FIFO sequence. A replay with the same
   key and request returns the prior admission; a conflicting payload is rejected.
4. The persistent admission queue also acts as the dispatch outbox. Dispatchers
   claim eligible work subject to worker ordering, root capacity and shared
   scheduling capacity, then invoke the existing Run admission/execution path.
5. Settlement records the outcome, releases the appropriate capacity and makes
   results available to the waiting parent. Retries and recovery must retain
   identities rather than create replacement child Runs.

Different workers can execute concurrently. Assignments to one worker remain
ordered. A worker is not an operating-system process: dispatch hosts and Run
workers execute many logical worker identities.

## Coordination instructions and shared edits

The bundled Markdown files `packages/backend-core/resources/prompts/subagent-parent.md`
and `subagent-child.md` own the coordination text. `GaiaPromptTemplateLoader` resolves
them relative to the backend-core package (not the working directory), validates
and normalizes both resources, and caches an immutable pair. Core composition
injects `SubagentPromptTemplates` into the policy and model tool. Missing, blank,
NUL-containing or oversized resources fail loading; there is no silent inline
fallback. The package verification script loads both files from the packed artifact.

The model-facing `SubagentTool` adds the same parent coordination guidance to
`subagent_spawn` and `subagent_message`. Parents assign scope, dependencies and an
expected result; independent assignments may run together, while dependent work
waits for prerequisite results. Parents review and validate the combined result.
FIFO ordering applies to one worker, not to assignments across different workers.

`SubagentPolicyResolver.resolveConfiguration` appends shared child guidance to
the selected specialist Assistant's instructions, preserving those instructions.
Ordinary children and specialists with empty or absent instructions receive the
same shared guidance. Children stay in scope, report blockers or conflicting
edits, preserve others' work, and return findings, artifact references, changed
files where applicable, validation and remaining integration needs.

For coding tasks, the parent should assign distinct files/modules and agree on
shared interfaces. Give a shared file one editor or sequence changes with a fresh
read before each edit. Children use the assigned checkout and coordinate before
resetting, cleaning or switching a shared branch. Separate worktrees can help
isolate overlapping implementation when the environment supports them, but remain
optional and still need integration, conflict resolution and testing.

These are model instructions, not file locks, enforced ownership or automatic
worktree provisioning. Tool authorization, approvals and capacity remain the
runtime boundaries. Noncoding tasks do not require a Git workflow.

Spawn and new follow-up admissions resolve configuration through the same policy.
The composed instructions are captured in the admission and passed to the child
Run; dispatch/recovery consumes that snapshot rather than rewriting it. Existing
admitted work and saved Assistant records are not retroactively changed.

The opt-in `SubagentCoordination.acceptance.ts` campaign runs actual Azure parent
and child Runs against disposable storage. It registers a test-only scratch JSON
file tool with no ownership locks or dependency ordering, verifies two children
preserve each other's shared-file edits, checks a dependent result, confirms a
saved specialist receives both instruction sets, and requires parent validation
and completion. A fresh persistent ledger caps it at 32 physical requests. It
does not exercise real repository worktree integration or guarantee model compliance
for arbitrary assignments; ordinary CI does not make paid calls.

## Capacity is different from longevity

A **root task** is the top-level Run and its delegated work, not the entire chat.
The default three concurrent assignments and eight active participating workers
measure different resources:

- Eight open specialists can participate in one task; three assignments can
  occupy that task's execution slots while the others wait or remain idle.
- A completed assignment releases its execution slot but leaves its worker open.
  Closing the worker releases active-worker capacity once closure settles.
- Neither limit counts all assignments or worker identities ever created in the
  conversation. Reusing a worker does not require creating another identity.

Shared scheduling adds deployment and per-user limits across roots. Persistent
round-robin state selects eligible users; it does not preempt running work.
An admitted child occupies its reserved slot through approval waits until terminal
settlement. Parents waiting for children do not consume child slots. Queue capacity
does not create provider capacity or Run-worker processes.

| Capacity control | Default | Scope |
| --- | --- | --- |
| `runs.subagents.maxConcurrent` | 3 | Reserved child assignments in one root task |
| `runs.subagents.maxTotal` | 8 | Open/closing workers participating in that root task |
| `runs.subagents.scheduling.maxConcurrentPerUser` | 20 | Reserved child assignments across that user's roots and conversations |
| `runs.subagents.scheduling.maxConcurrent` | 100 | Reserved child assignments across dispatchers sharing the database |

These are configurable starting points, not measured optimal values for every workload.
Keep execution concurrency finite and size it against provider quotas, Run-worker capacity,
queue delay and ordinary-chat responsiveness. More simultaneous children do not necessarily
finish a task faster. Worker participation can be raised separately, or set to `null` when
an operator deliberately removes that ceiling; retained history still needs storage management.
See the [capacity configuration](../core-concepts/subagents.md#worker-capacity) for ranges,
per-user overrides and the separate aggregate scheduling policy. No automatic capacity
autotuning is implied by these settings.

Request counts, token budgets, assignments, task duration and tool rounds have no
implicit cumulative ceiling when no finite policy is configured. Concurrency,
permissions, cancellation, provider limits and bounded observations still apply.
An explicit deadline includes waiting time; restart cannot reset it.

## Waiting, progress and recovery

`subagent_wait` saves a continuation instead of repeatedly polling the model.
Persisted reports or child settlement can wake the same parent. The parent may
publish an ordinary intermediate message, continue useful work, or wait again.
Before normal finalization it joins unfinished children and consumes their results.

The explicit `mode: "any"` predicate wakes on the first eligible result. The
default remains `all`. Wait selection and delivery are scoped to the parent Run
and invocation. A checkpoint retry reads the same receipt. An implicit final
join still requires every outstanding child. In-process admission and completion
hints request a dispatch pass immediately. A two-second repair sweep remains
responsible for missed notifications and cross-process progress.

The built-in Knex event store uses `appendOnce` for worker progress. Live
publication and recovery can race to publish the same event. Within one
transaction the store locks the Run's sequence allocator, checks the event
identity and allocates a sequence only for a new event. The losing publisher
gets the existing record. This prevents a duplicate retry from consuming a
sequence and leaving a gap in the parent's replay stream.

### Agent Teams

[Agent Teams](../core-concepts/agent-teams.md) adds a bounded plan per root
Run. The deployment and conversation must opt in. A versioned role preset
supplies specialist defaults, and each new plan binds workers independently.
Clients read the plan, attempts and ordered events through authenticated routes.
Existing worker Run resources handle cancellation, approval and inspection.

The parent row serializes admission, review and finalization. A successful
assignment creates the worker admission, child Run, attempt, pending settlement,
event and idempotency receipt together. A stale binding or task revision rolls
back the transaction. `subagent_board_pending` indexes unfinished assignments.
Read repair and the background sweep both consult canonical Run status.
Concurrent repair under the same parent lock rechecks the revision. Settlement
allows review. Only acceptance releases a dependency.

The lead must observe current plan changes and resolve outstanding decisions.
The finalization record stores a proposed answer for restart. An unresolved
plan returns a durable decision observation. A repeated premature answer on
the same revision fails instead of looping. Abandoned work yields a partial
board. Directed notes address exact active child attempts, carry no authority
and are excluded from readiness and approval predicates.

### Result delivery

Result delivery shares the ordinary Run context pipeline. Checkpoint executors persist
canonical outputs first, then register their Run/checkpoint/provider-call identities
with `RunExecutionSession`. `RunToolResultBudget` chooses a joint model-facing projection
before `RunContextManager` counts or compacts the request. Provider codecs locate native
result slots by call identity; they do not interpret arbitrary tool text as authority.
Google calls without wire IDs additionally require the latest ordered result batch,
matching tool name and exact checkpoint-derived output.

The checkpointed `subagent_wait` path requests complete child text before storing its
tool result; it does not apply the older per-child preview ceiling first. Implicit
completion joins and historical recovery observations remain bounded message summaries,
with canonical child Run references. They do not invent tool-call identities or acquire
permission to expand arbitrary text. `subagent_inspect` remains a paginated history view.

Complete results may exceed 32K characters when the full provider request fits below
the context trigger after reserving response space. Otherwise smaller complete results
and bounded excerpts share that space; every omitted result retains an exact reference.
The canonical output is never replaced by the projection. Pending approvals are not
executed by this process, and explicit read pages remain readable. The selected working
context is protected and persisted before inference; interrupted tool execution restores
stored outputs without repeating completed side effects. Missing counting information
uses a conservative shared character fallback, while ordinary context validation still
fails closed when a safe request cannot be established. See the
[result retrieval contract](../core-concepts/long-running-runs.md#retrieve-exact-results-and-handle-failures).

Progress publication uses an outbox and durable observation receipts. A retry
must deliver the same observation without inventing provider tool calls or losing
attribution. Progress is task data, not consent or hidden reasoning, and never
reopens a terminal parent. Bounded history and pagination prevent unbounded
context growth; canonical Conversation, Run, Message and Media records remain
the authoritative content.

The Run engine preserves checkpoints, tool outcomes, approvals and consumed
policy across supported interruptions. Ownership/lease fences prevent a stale
executor from committing as the current owner. An uncertain external side effect
is not permission to repeat it. Historical legacy Runs without checkpoints cannot
be relabelled recoverable after the fact.

## Usage and explicit budget exhaustion

`KnexSubagentUsageLedger` persists shared parent/child usage and outstanding
reservations. Each physical provider attempt reserves conservative input/output
allowances before dispatch. Known usage settles once and releases the unused
portion. Missing usage remains conservatively accounted for. Retries and
compaction also participate; transport retries must not escape accounting.

Optional monetary admission uses configured model pricing and does not constitute
a provider invoice or cover arbitrary external tool charges. Unknown pricing or
unsupported tariff assumptions cannot silently count as free use.

An explicit exhausted budget preserves the Run as `waiting_for_budget`. An owner
extension uses revision checking and idempotency and remains subject to operator
policy. A separate authorized resume continues the existing Run. Neither restart
nor extension alone silently resets consumption or resumes execution.

## Authority, cancellation and voice

The child receives its assignment and its own history, not implicit access to the
parent's entire transcript, unrelated chats or personal memory. Effective tool
selection intersects the authorized scope and specialist restrictions; child
coordination and private-memory tools are excluded. Children cannot recursively
spawn grandchildren in the supported one-level delegation model.

Approval belongs to the exact child Run, request and arguments. Parent activity
is a projection, not a second approval authority. Voice decision integration
binds the selected child request to current session/task authority; ambiguity
requires clarification, which grants no consent. A stale readback or reconnect
does not authorize a changed request.

Stopping a turn cancels that Run and leaves the worker reusable. Closing a worker
prevents new admissions and durably requests cancellation of outstanding work;
closure may remain `closing` while cancellation settles. Parent failure or
cancellation applies to that parent's assignments. Retained history stays readable.

Live audio has a separate connection lifecycle. Accepted background tasks use the
same Run engine; End Call does not cancel them or pending approvals. Completion
persists without reopening an ended call. Children do not speak independently.

## Client and contract responsibilities

Clients recover canonical Runs, worker revisions, events and approval checkpoints.
They must not infer completion from silence, an idle worker or a local spinner.
Keep an uncertain operation's original key, payload and parent until its outcome
is resolved. A new parent changes the operation; it is not a transparent retry.

The React inspector groups presentation by responsibility under
`apps/frontend/src/components/Chat/Subagents`, with shared Run/Message views.
SDKs expose worker operations alongside ordinary Run APIs. Request validators
live in HTTP `requests/subagents`; router-local `openapi/` modules reuse them.
Generated specs are checked in CI. See [OpenAPI generation](../guides/openapi-generation.md).

## Validation and operations

Result delivery uses the Run context adapter's complete-request counter. Azure Responses
attempts native counting before selecting a known-base-model tokenizer estimate or the
conservative unknown-model fallback. Structured-output schemas are included, and a tiny
complete result can be cheaper than its reference envelope. See
[long-running Runs](../core-concepts/long-running-runs.md#retrieve-exact-results-and-handle-failures)
for selection, retrieval and counting limitations; estimates do not replace reported usage.

Unit tests cover policy, lifecycle, accounting and projections. Integration tests
cover actual persistence, transactions, leases, dispatch, HTTP and progress.
Isolated acceptance tests under `test/acceptance/runs` exercise default short
tasks, work beyond former limits, recovery, approvals, cancellation and explicit
budget extension. Live-provider and native/audio qualification are separate
evidence; a scripted provider or successful build does not establish them.

Upgrade compatible API/Run workers together, preserve continuation keys, rehearse
database compatibility on a backup, and drain active tasks before a local backend
switch. Preserve owner data, sessions, configuration and captured policies.
