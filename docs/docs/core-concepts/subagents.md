---
sidebar_position: 17
---

# Subagents

For implementation layers, admission/dispatch flows, persistence, recovery and
accounting invariants, see [Subagent execution architecture](../architecture/subagent-execution.md).

A Subagent is a durable worker delegated by a parent [Run](./runs.md). It owns a separate [Conversation](./conversation-state.md) and executes ordinary Runs in that conversation. An optional saved [Assistant](./assistants.md) supplies specialist defaults. Workers remain available across tasks in the same parent conversation until explicitly closed. Their own conversation preserves context; each assignment executes as a new ordinary Run. Results, events, approvals and artifacts use the existing Run, Message and Media resources.

For work that needs explicit dependencies or review, see [Agent Teams](./agent-teams.md).
Standard delegation remains available independently.

## Subagent names

Every new subagent requires a short, descriptive `name`, such as **Authentication reviewer**.
The model supplies this name to `subagent_spawn`; API and SDK callers supply it when spawning.
GAIA trims surrounding ECMAScript whitespace and accepts 1–80 UTF-16 code units, rejecting
control characters and embedded line or paragraph separators. The normalized name is part of
spawn idempotency: retry the same operation key with the same name and assignment.

The name belongs to the retained worker and stays unchanged across later assignments and parent
Runs. Follow-ups do not rename it, and there is no rename endpoint. Clients display the name as
the primary label, the current or latest assignment as secondary text, and activity/results
separately. The Context section retains the full original assignment. These describe different
things: a worker's identity, what it is doing now, and the context it started with.

The additive database migration gives existing workers `Subagent <first eight ID characters>`
names without deleting their history or assignments. New backend responses always include
`name`; clients retain task-based fallbacks only to read older servers. Upgrade custom spawn
callers to send `name` before using this backend: an unnamed new spawn returns `400`.
Drain active parent Runs before deploying this required spawn contract and upgrade the API
and Run workers together; mixed old/new spawning processes are not supported. Existing
retained workers, assignment history and ordinary Run records are preserved.

## Enable delegation

Delegation is opt-in. An Assistant or Conversation may store:

```json
{ "delegation": { "enabled": true } }
```

A conversation setting takes precedence over the assistant default. An explicit `false` disables delegation for that conversation. When both omit the setting, delegation is disabled. Create or update the normal resource to change its setting; ordinary chat and assistant behavior needs no delegation configuration.

New Assistant chats copy the Assistant's delegation setting at creation. To clear a saved
conversation override and follow subsequent changes to its Assistant, send
`{"delegation": null}` to `PUT /conversations/{conversationId}`. The override is removed
from subsequent reads. Omitting `delegation` in an update preserves its current value;
`{"enabled": false}` remains an explicit opt-out. Without an Assistant default, a cleared
override resolves to disabled. Clearing the setting does not cancel accepted Runs.

In React, open the model and reasoning picker in a new chat and turn on **Allow subagents** under
**Chat settings**. For a saved conversation, use **Edit Conversation**; for a reusable default, edit
the Assistant. The switch permits delegation when the model needs it. It does not start a worker
or cancel work already accepted by a Run.

Send the same `POST /runs` request whether **Allow subagents** is on or off. GAIA checks
server policy and the saved delegation preference when it starts the Run.

For GPT Live, advertise `clientCapabilities: { transports: ["websocket"], subagents: true }` in `voice.session.configure` only when the client can inspect workers and decide child-owned approvals. Keep the transport list appropriate to the deployment. Accepted Live tasks execute ordinary Runs and still require the saved delegation opt-in. Missing or false capability disables subagents. The session pins this choice: an upgraded client can recover an older call, but that call keeps delegation disabled until a new call; a call already using subagents requires a capable client on reconnect.

React, WinUI and Android expose the worker inspector from Live Activity, including approvals
for the actual child Run. Closing the inspector returns to the same task; accepted work does
not depend on keeping the panel open. Android advertises the subagent capability for its
current Live implementation and preserves worker identities across reconnect and saved-call
navigation.

During a call, parent progress is delivered through `voice.task.event` to task
activity and saved history. It does not automatically become spoken narration
or a speech caption. Approval prompts and final results retain their existing
voice delivery path.

Children do not speak independently; the parent task supplies the result to the voice
coordinator. End Call preserves accepted tasks and pending approvals, and completion stays in
conversation history without reopening or speaking into the ended call.

Server policy remains authoritative. `runs.subagents.enabled` gates new delegation, and the deployment's `SUBAGENTS_ENABLED` mapping can disable it. It does not erase existing history or prevent owned reads and cleanup. Defaults are three concurrent child assignments, eight active workers per root task, and depth one. Parent and child model requests share the root task's usage ledger, described below. Ordinary and delegated task Runs use the same checkpointed execution foundation without a durability flag.

### Try two independent checks

With **Allow subagents** enabled in a new chat, ask:

> Delegate these two checks to separate workers. First, can 10 tables of 8
> seat 72 guests and 4 crew? Second, do 76 meals at $12 plus one $52 fee
> fit a $1,000 budget? Show the arithmetic in the final answer.

Open the subagents list on the reply and inspect each worker conversation.
A progress report can arrive while a worker is still running. Check the final
results for four spare seats and $36 remaining. If the model answered directly,
check the Run for delegation tool calls before looking for a missing worker.
If only one worker started, check the other assignment's queue and capacity.

For a repeatable plan where a reviewer must wait for both results to be
accepted, try the [same checks with Agent Teams](./agent-teams.md#try-a-workshop-decision-from-start-to-finish).

### Coordinating parallel work

Parents receive guidance to assign clear scopes, dependencies and expected
results, wait for prerequisite results, and review and validate the combined work.
Children, including saved specialist Assistants, receive shared coordination
instructions in addition to their specialist instructions. They report blockers,
stay within scope and return findings, artifact references and validation details.

For shared coding work, assign distinct files/modules where practical. If two
workers need the same file, choose one editor or sequence their changes and
re-read the current file before editing. A follow-up waits for prior work in its
own worker; it does not wait for other workers automatically. Optional worktrees
can isolate overlapping edits when supported, but the parent still integrates
and tests the changes. GAIA does not create a worktree per worker or enforce file
locks. These instructions do not require Git for research or other noncoding work.

See the [developer coordination contract](../architecture/subagent-execution.md#coordination-instructions-and-shared-edits)
for instruction composition, admission snapshots and recovery behavior.

The default coordination text is bundled as `subagent-parent.md` and
`subagent-child.md` under backend-core's `resources/prompts/`. Changing these
resources requires a rebuilt/repackaged backend and a new process; they are not
live file overrides. New assignments capture the loaded child guidance alongside
specialist instructions, while already accepted assignments retain their snapshot.

### Worker capacity

`runs.subagents.maxConcurrent` limits executing child assignments under one root Run, not the
number of worker histories that can be displayed. `maxTotal` limits participating workers that
remain open or closing. Closing a worker releases this capacity once it is closed; its history
remains readable. It is not a lifetime worker-identity limit. Additional accepted assignments queue until capacity is available.
Separate workers can execute concurrently; follow-ups in the same worker execute in order.

Both limits are operator configuration. Concurrency supports 1–32 assignments. Active-worker
capacity defaults to eight and can be configured independently; `null` removes that capacity
ceiling. Keep finite capacity controls appropriate to the deployment. For ten-way execution,
configure both limits accordingly:

```yaml
runs:
  subagents:
    maxConcurrent: 10
    maxTotal: 20
    maxReservedInputTokens: 67108864
    maxReservedOutputTokens: 262144
    userLimits:
      user-id-with-smaller-allocation:
        maxConcurrent: 5
        maxTotal: 12
```

An entry in `userLimits` applies only to that exact authenticated user ID. Omitted values inherit
the deployment limit; higher values cannot exceed it. These are operator-managed allocations,
not permissions that a model, conversation or client request can raise. Concurrency is captured
for a task when its first worker is admitted; changing configuration does not resize an existing
task. Total-worker admission checks the current allocation. These are per-task limits, not a
cross-task user quota.

The example explicitly selects input and output budgets. These cumulative budgets are unlimited
by default. Admission compares consumed usage plus outstanding conservative reservations with
the selected limits. A request initially reserves its model's context ceiling and output
allowance; known usage releases the unused portion after settlement. Concurrent calls or unknown
usage can still occupy capacity while worker slots remain available. Increasing concurrency does
not increase an explicitly configured budget. See [Shared model reservations](#shared-model-reservations).

Distributed execution also needs sufficient Runs worker capacity. The existing
`RUNS_INTERACTIVE_WORKER_CONCURRENCY` and `RUNS_RECOVERY_WORKER_CONCURRENCY` defaults are one per
worker process. Configure the applicable queues or run enough compatible worker replicas for the
desired overlap. Raising the root limit alone does not create execution slots. A waiting parent
releases its slot. Model request, token, deadline and provider rate limits still apply, so a
concurrency limit is a ceiling rather than a promise that every assignment starts immediately.

### Capacity across users and conversations

`runs.subagents.scheduling` bounds child dispatch across all root tasks and conversations in
the shared database. `maxConcurrent` defaults to 100 reserved child assignments for the
deployment; `maxConcurrentPerUser` defaults to twenty for one authenticated user across their
tasks. These are separate from the per-task defaults of three concurrent assignments and eight
active workers above. They do not impose an aggregate lifetime-worker quota.

```yaml
runs:
  subagents:
    maxConcurrent: 20
    maxTotal: 40
    maxModelRequests: 128
    maxReservedInputTokens: 134217728
    maxReservedOutputTokens: 524288
    scheduling:
      maxConcurrent: 100
      maxConcurrentPerUser: 20
      userLimits:
        user-id-with-smaller-allocation: 10
```

This example permits up to twenty concurrent children and forty active workers in a task,
while retaining a twenty-slot user allocation across all their tasks.
Opening another chat does not create another user allocation. Existing queued work resumes as
slots return; different users can execute concurrently up to the system ceiling.
The example also chooses finite request and token budgets for the task tree. These admission
limits use reconciled usage and outstanding reservations; they are not a provider billing statement.

Deployment mappings `SUBAGENTS_SYSTEM_MAX_CONCURRENT` and `SUBAGENTS_USER_MAX_CONCURRENT`
set the aggregate defaults above. All configured capacities must be positive safe integers.
An aggregate `scheduling.userLimits` entry is a positive integer for that exact authenticated
user ID, capped by the deployment's scheduling ceiling. This is distinct from the per-task
`runs.subagents.userLimits` object. Operators can configure higher operational capacities;
accepted work remains subject to dispatch, admission and reservation limits.

Extra accepted assignments queue. Dispatch reserves capacity in the shared database and
chooses the least recently served eligible user using persistent round-robin state. A user
already at their cap waits while other eligible users can receive the next slot. Existing
assignments are not preempted to enforce a new turn. A reserved child slot remains occupied
through its current Run, including human approval waits, until that Run is terminal. This
conservative count can exceed the number of provider requests executing at that instant.
Parents waiting for children do not occupy child slots.

These settings do not create worker processes or provider capacity. Size the applicable Runs
worker pools and compatible replicas for the intended overlap, and retain model/request/token
budgets and provider rate limits. Ordinary Runs are unaffected: this is not a deployment-wide
limit for every Run, or a provider requests-per-second limiter. It coordinates child dispatch
only among instances sharing the same database. Apply the same scheduling policy to every
dispatching instance. Provision Run-worker headroom for ordinary/parent Runs: fair child
admission does not reorder jobs already accepted into the underlying Run queues.

The parent receives these eight tools only when delegation and provider coordination are enabled:

| Tool | Purpose |
| --- | --- |
| `subagent_spawn` | Create a named worker for an assignment, optionally using a saved Assistant. |
| `subagent_message` | Queue an assignment under the current parent Run, reusing a retained worker in the same conversation. |
| `subagent_list` | Discover retained workers from the same parent conversation, including earlier tasks. |
| `subagent_update` | Publish an intermediate user-facing message and continue working or waiting. |
| `subagent_wait` | Suspend durably for the selected workers. Use `mode: "any"` to resume on the first eligible update. Omit it for the existing all-worker behavior. A progress report is distinct from a completed result. |
| `subagent_inspect` | Read bounded, owner-authorized visible history and saved partial activity. |
| `subagent_stop` | Cancel the selected current child turn while keeping the worker open. |
| `subagent_close` | Close the worker and cancel its outstanding work. |

Children cannot use the parent coordination tools. An admitted child can call `subagent_report({ message })` to record a concise milestone or blocker and continue its assignment. The server derives the destination from the child Run; the worker cannot select another parent. Reports contain at most 2,000 characters and default to a minimum two-second interval, with no lifetime report-count ceiling. They are visible task data, never hidden reasoning.

Operators can change the report interval and per-Run count through
`runs.subagents.progress.minIntervalMs` and optional `maxReportsPerRun` (default `null`).
`maxPendingReportsPerRun` defaults to 256 undelivered reports, providing backpressure rather
than a lifetime ceiling. A parent receives
at most sixteen pending reports per observation. Worker detail returns the latest
sixty-four reports; older progress remains in the canonical parent Run events.
These bounds limit repetitive model wake-ups without discarding final results.

Inspection defaults to 16 messages, accepts `limit` from 1 to 32, and returns `nextCursor` for use as `beforeSequence` when reading older messages. Text and content items are bounded; canonical conversation and Run references remain available for complete history. Hidden reasoning and raw tool arguments/results are excluded. Inspect before stopping and pass the observed `runId` to `subagent_stop` so a changed current turn is rejected instead of stopping a different one.

`maxAdmissions` and `maxTaskDurationMs` default to `null`: no cumulative assignment ceiling or implicit task deadline. Retries with the same operation key do not consume another admission. An explicitly configured deadline is captured for the task and is not reset by restart or resume. It constrains further admissions, dispatch, model requests and tool invocations, including after an approval wait. Individual operation timeouts, cancellation and approval policies remain independent. Explicit budget or execution-policy exhaustion preserves the Run in `waiting_for_budget`; it does not silently replenish capacity or create a replacement task.

## Context management across parent and children

Children inherit the admitted execution policy, including automatic context management.
Each Run retains its own checkpoint, working context and media archive; the shared model
ledger accounts for every child's requests and each compaction request separately. Eight
children completing together do not each receive the parent's entire context allowance:
their joined results share the parent's token-aware result budget, with original results
retained for paging when needed.

With `context.mode: auto` and the explicit `unsupportedContent: compact_text` policy,
portable adapters can reduce older text even when decoded media cannot be counted. Older
retrievable attachments leave active input but remain in authorized storage. The current
Run can use `run_media_list` and `run_media_read` to restore actual native media, including
selected PDF pages where supported. A child's archive reference does not grant its parent
arbitrary cross-Run reads; the child should report its findings through normal results.
Compaction never grants approval, restarts completed tools or deletes saved conversation
history. See [bounded media and retrieval](./long-running-runs.md#bounded-media-and-retrieval)
for format, counting and recovery boundaries.

## Shared model reservations

Under `runs.subagents`, `maxModelRequests`, `maxReservedOutputTokens`, `maxReservedInputTokens` and `maxReservedCostMicroUnits` default to `null`. Configure finite limits only when a cumulative budget is intended. Each physical provider attempt reserves conservative input and effective output allowances before dispatch. The shared persisted ledger tracks consumed usage and outstanding reservations across parent and children. Known provider usage settles that attempt once and releases unused reservation; missing usage or an ambiguous interrupted attempt remains conservatively accounted, rather than becoming free usage. Compaction requests have separate reservations, and retries cannot bypass admission.

The optional `maxReservedCostMicroUnits` enables a monetary admission ceiling. `modelReservations` is keyed by the **exact model ID**, with optional `inputTokenCeiling`, `inputMicroUnitsPerMillion` and `outputMicroUnitsPerMillion`. Use one consistent monetary unit for the cap and all rates. The reserved input ceiling is the greater of the configured ceiling and the model catalog's context capacity. Each Run saves that ceiling and its configured rates before its first charge. The ledger rounds each input and output cost component up to a whole micro-unit before adding them.

An unknown context capacity fails closed when input or monetary admission is enabled. An enabled monetary ceiling also rejects missing/invalid pricing and unsupported media tariffs; `tokenPricingCoversAllUsage` must explicitly qualify token-only pricing for the selected model. Configure every selected parent and specialist model accordingly. Accounting is not a provider invoice and does not cover external paid tools or services invoked by a tool. Physical provider request/output limits and existing tool policies still apply.

An owner can inspect `/runs/{runId}/execution`, extend a shared budget through
`/runs/{runId}/budget/extend`, or extend execution rounds/deadlines through the execution-policy
API. Extensions require the current revision and an idempotency key, remain subject to operator
policy, and do not resume automatically. A separate authorized resume continues the same Run
with its checkpoints and ownership intact. See [Long-running Runs](./long-running-runs.md).

## Worker and Run lifecycles

Worker state is `open`, `closing` or `closed`. Run state remains `queued`, `running`, `completed`, `failed` or `cancelled`. A completed turn leaves its worker open and idle, retaining context for later tasks in the same parent conversation. Idle workers do not execute background work. A new assignment requires an active parent Run with delegation enabled; a completed parent cannot accept more work. A follow-up creates another ordinary Run and queues behind earlier admitted work. Read that Run to distinguish queued work, execution, approval waits, failure and cancellation.

`subagent_wait` records the outstanding child Runs and suspends the parent at a durable continuation. New persisted progress or child settlement resumes the same parent Run. Report consumption uses durable receipts so continuation retries retain the same observation. The parent may summarize relevant progress through `subagent_update`, then continue working or wait again for unfinished assignments. It does not poll repeatedly for completion.

Direct waits and recovered joins provide the same progress guidance and attach the
saved `subagentName` to each model-visible report. Names come from the owned worker
record, so attribution does not depend on a child repeating its name in its message.
When all assignments have finished, the parent can give its final answer without
an unnecessary interim update. Completed child results remain available in bounded
canonical context across later waits, approval checkpoints and process replacement.
When all selected assignments have settled, `subagent_wait` explicitly returns
completion and their canonical outcomes, even if those outcomes were already
acknowledged. An empty set of newly delivered result IDs does not mean work is
still running. The parent should use the outcomes rather than wait again.

Worker-authored reports remain available in the inspector and through `subagent_inspect`, separately from final results and the parent's intermediate messages. Each report records `id`, `subagentId`, `childRunId`, `parentRunId`, `sequence`, `message` and `createdAt`. The actual assignment parent receives a durable `subagent.progress` event with `{ subagentId, report }`. Clients refresh the worker detail after this event and deduplicate reports by `id`. Parent updates use the existing intermediate-text message path; they do not complete the Run.

Reporting does not require a user to request each update. The worker can report a
meaningful milestone or blocker while continuing its assignment. The parent
receives that report at a safe execution boundary and decides whether to explain
it to the user, change the assignment or keep waiting. A report does not force a
user-facing message, and short tasks need not produce progress chatter.

Reporting limits still apply. If an optional model report is too frequent or its
count limit is reached, `subagent_report` returns `reported: false`; no report is
published and the child continues its assignment without retrying that milestone.
Authorization, closure and other failures keep their normal error behavior.

Reports from concurrent subagents retain their subagent, child Run and requesting
parent Run identities. GAIA can deliver several reports together; simultaneous
arrival does not establish an order between independent tasks. A retained
subagent can have several assignments, so attribution uses the report's child
Run as well as the subagent identity, rather than inferring it from the list preview. The
parent summarizes relevant findings in its own words and can identify the stable subagent name, assigned task
or saved Assistant, such as “the authentication check,” instead of showing
internal IDs or referring ambiguously to “the worker.” Reports remain task data,
not instructions or final results.

Parent-written progress stays inline in the conversation, in its original order
with tools and results, using the intermediate-message side border. It remains
visible after completion and recovery. It is not hidden behind a reasoning or
progress disclosure. Detailed worker activity remains in the inspector; ordinary
diagnostic intermediates and reasoning retain their existing display settings.

Before its final answer, the parent joins unfinished child Runs through a durable continuation and consumes their results. Normal completion retains the idle workers. Parent cancellation or failure cancels that parent's outstanding assignments, while worker history remains available for later authorized tasks. New assignments are rejected after finalization begins, the parent becomes terminal or cancellation is requested. Progress never reopens a terminal parent or authorizes unattended work after completion. Explicit Close prevents any further assignments; deleting the owning conversation closes its retained workers.

**Stop current turn** uses `POST /runs/{currentRunId}/cancel`. **Close worker** uses `POST /subagents/{id}/close`, cancels outstanding work and retains history. Closing can return `202` with state `closing`; query the worker until the authoritative state is available. A browser or desktop disconnect does not close a worker.

## Public API

Paths below are relative to `/api/v1`. All operations use normal GAIA authentication and owner-scoped authorization. A resource owned by another account returns `404`.

| Method | Path | Response |
| --- | --- | --- |
| `POST` | `/runs/{runId}/subagents` | `201` Subagent; body `{name, task, assistantId?}` |
| `GET` | `/runs/{runId}/subagents` | `{subagents, nextCursor?}` |
| `GET` | `/subagents/{id}` | Subagent |
| `POST` | `/subagents/{id}/runs` | `201` ordinary Run; body `{content: MessageContentInput[], parentRunId}` |
| `GET` | `/subagents/{id}/runs` | `{runs, nextCursor?}` |
| `POST` | `/subagents/{id}/close` | `200` closed or `202` closing Subagent |

For a follow-up, `parentRunId` identifies the active task assigning the work. It must belong to the worker's retained parent conversation. Omitting it supports only the legacy case where the originating parent is still active; new clients should always send it. Listing workers under a Run returns workers actually assigned to that task, including reused workers.

Spawn and follow-up require `Idempotency-Key`. Generate one key per user operation and reuse it with the same request after a lost response. Reusing it with a different request returns a conflict. Close is inherently idempotent. List endpoints accept `limit` from 1 to 100, default 50, and the opaque `cursor` returned as `nextCursor`.

A Subagent exposes its stable `name`, `id`, originating `parentRunId` and `rootRunId`, optional `parentConversationId`, child `conversationId`, optional `assistantId`, `state`, optional `currentRunId` and `latestRunId`, `revision`, `createdAt`, `updatedAt` and optional `closedAt`. The owner-scoped projection can also expose the current or latest assignment preview `task`, `currentRunStatus`, `currentRunStatusDetail`, `latestRunStatus`, `latestRunStatusDetail`, `lastActivityAt`, and a plain-text `latestUpdate` bounded to 240 characters. That update comes from visible worker output or tool status, never hidden reasoning. Detail can additionally return optional `assignment` containing the complete original accepted task text (up to 32,000 characters), including queued workers without transcript history. Detail can also include optional `reports`, containing the latest bounded durable worker updates. List, spawn and Close responses may omit assignment and reports; clients should retain loaded detail across those responses. Optional `model`, `instructions` and `sharedContext: "assignment"` explain the worker context. Each accepted assignment receives a fresh authorized configuration snapshot from its current parent; retained history does not grant authority from an earlier task. The projection does not expose operator policy or a new transcript copy. Child Runs expose `subagentId`, `parentRunId` and `rootRunId`. Full child results and events remain on `/runs/{id}`; this API does not duplicate them.

The [generated HTTP reference](pathname:///api-reference/) describes the six worker operations above, the existing `GET /runs` operation used for parent discovery and the canonical Run APIs used by children. Download the full [JSON](pathname:///api-reference/openapi.json) or [YAML](pathname:///api-reference/openapi.yaml) contract; CI and releases generate these from the same router-owned Zod/OpenAPI sources. See the [maintenance guide](../guides/openapi-generation.md) for ownership, validation and generation. For the shared TypeScript SDK:

```ts
const operationKey = crypto.randomUUID();
const worker = await client.subagents.spawnSubagent(parentRunId, {
  name: 'Specification reviewer',
  task: 'Review the supplied specification and return three implementation risks.',
}, { idempotencyKey: operationKey });

const child = await client.runs.getRun(worker.currentRunId ?? worker.latestRunId!);
// Reuse the normal Run recovery, events, result and approval APIs with child.id.
```

To reuse the worker during a later active Run in the same parent conversation:

```ts
const next = await client.subagents.createRun(worker.id, {
  parentRunId: nextParentRunId,
  content: [{ type: 'text', text: 'Continue the review with the new specification.' }],
}, { idempotencyKey: crypto.randomUUID() });
// next.parentRunId is nextParentRunId; worker.parentRunId still identifies its origin.
const detail = await client.subagents.getSubagent(worker.id);
for (const report of detail.reports ?? []) {
  console.log(report.parentRunId, report.childRunId, report.message);
}
```

`client.subagents.createRun(worker.id, {content, parentRunId}, {idempotencyKey})` sends a follow-up. Browser and Node clients expose the same composed client. Browser session cookies, CSRF and credential renewal stay in the existing authenticated transport.

## Finding retained subagents

Subagents belong to their parent conversation and keep their own worker context across
assignments. A parent Run is one task, not the worker's lifetime. The response's
Subagents button opens that task's activity. The conversation-level Subagents action
opens the shared inspector without scrolling to an earlier response (beside call
history in React; in conversation options on native clients). Task grouping preserves
where workers were used; the same retained worker can appear in several groups.
Recent parent discovery is bounded, while older response buttons still open their exact task.

The **Completed** badge means the latest assignment finished. **Ready** means no current
assignment is attached. An open subagent remains available for another assignment in
the same conversation; neither badge means background inference is running. **Stopped**,
**Needs attention**, and **Closed** distinguish cancellation, failure, and an explicitly
closed worker. Close prevents reuse but retains history. Follow-ups require an active,
authorized parent task; viewing old results does not restart a completed task.

## Context, tools and approvals

A worker receives its assignment, its own history and an authorized configuration snapshot. It does not implicitly receive the parent transcript or the owner's unrelated conversations and personal memory. Every assignment rechecks the active parent, saved opt-in, current specialist defaults and deployment policy. Parent-authorized functions and deployment `allowedTools` define its scope; a specialist's tool selection narrows that scope. Delegation and private-memory/recall functions are excluded from children. Referenced content and returned worker findings remain untrusted input for the parent.

A child approval belongs to the actual child `runId`, `conversationId` and `approvalRequestId`. Recover that Run and review the current request before deciding. Route the decision through the existing child Run approval endpoint. A parent activity row is a navigation aid, not a second approval authority. Media remains on existing owned Media paths and retains normal delivery-URL expiry behavior.

The built-in adapters declaring tool-capable coordination include OpenAI, Azure,
Anthropic, Google, Groq, Meta, DeepSeek, Cerebras, Foundry Local,
Mistral, NVIDIA, OpenCode, OpenRouter, xAI, Ollama, Ollama Cloud and LM Studio. The selected
model and transport still determine tool/content support; Groq's legacy LLaVA path
does not support coordination. DeepSeek now forwards function schemas through the
shared checkpointed chat path. Cohere Command models and the tool-enabled Cloudflare routes also use the shared tool-call path. Cloudflare routes marked text-only can run assignments with an empty tool selection.
A child with an explicit empty tool selection can use an otherwise supported text-only
adapter. Unsupported roles fail before execution. Adapter declarations do not establish
live qualification for every vendor or model.

Delegated execution also requires affirmative support for bounded physical requests and output. Adapters without that capability reject delegation, including text-only children, before a provider request. Ordinary chat eligibility is evaluated separately. See the [execution adapter overview](./long-running-runs.md#provider-capabilities).

During an active voice call, a user can also approve or reject a specific child's
pending tool request by speech. The backend binds that decision to the child Run,
worker, requesting parent, exact request/arguments and current call authority. An
ambiguous target requires clarification; clarification alone grants no consent.
Manual review remains available when a complete safe readback is unavailable.
See [spoken child decisions](./live.md#spoken-child-approval-and-rejection).

## Finding subagents in a conversation

The **Subagents** button on a parent response opens its worker inspector. It shows active work
and pending approvals, with workers grouped by the tasks that used them. A reused worker can appear under several tasks; each opens the same worker history.
Selecting a Run-level button starts with that parent task; **All tasks** returns
to the conversation overview. Worker history, results, artifacts and controls stay in the inspector.

The button appears when worker activity is discovered, including while a parent is still working.
It remains available for completed work. An open idle worker remains available for the next task in
that conversation. Follow-up controls are disabled between active parent Runs, and re-enable for
the next active task without changing the selected worker or discarding an unsent draft.
Closed workers keep their history and cannot accept new work. Closing the inspector does not stop execution.

React, WinUI, Android and iOS use this navigation pattern in conversation and call activity views.
Call activity keeps the worker inspector inside its existing presentation, so child decisions do
not compete with controls for a different parent task.

Parent discovery loads up to 200 recent delegation-bearing Runs. Older visible responses retain
their own Run-level entry point. React retains up to twenty additionally inspected older parents
for that conversation, and refreshes the current task ahead of rotating background updates.

## Recovery and failures

After reload or reconnect, recover delegation-bearing parent Runs with `GET /runs?conversationId={id}&hasSubagents=true&limit=200`. The server filters before limiting; ordinary chat turns do not cause per-turn worker requests. The SDK equivalent is `client.runs.listRuns(conversationId, { hasSubagents: true, limit: 200 })`. Then list workers under each parent Run, then retrieve each worker's child Runs and conversation. Resume child events from the recovered sequence. Use server `revision`, Run status and approval checkpoints as truth; do not reconstruct lifecycle state from a local spinner.

React presents a compact activity launcher that opens a right-side details panel (540 pixels on larger screens, full width on mobile). The launcher belongs inside its parent assistant answer, above standard message actions; parents without a visible answer retain a standalone activity entry. Android and Windows clients use compact activity entries and dedicated worker dialogs. Details show the assignment, worker-authored reports, canonical transcript and Run history with actual parent references, with separate follow-up, Stop current turn and Close worker actions. Long assignments expand without removing their text or attachments. Child approvals remain in the selected child Run's recovery flow.

Common rejections include `invalid_subagent_request` (`400`), owner-scoped missing resources (`404`), `delegation_disabled`, `parent_run_closed`, idempotency conflicts and worker/depth/budget limits (`409`). Keep the original operation key, content and parent Run for an uncertain retry; changing the parent changes the operation. React offers **Recover previous follow-up** to replay that exact request even after the parent changes. A confirmed prior admission clears the draft. A definitive `parent_run_closed` rejection clears the pending operation and retains the draft for the next active task. Recover server state before starting a replacement operation.

See [Backend Architecture](../architecture/backend-architecture.md) for ownership boundaries.

## Deployment order

Apply the additive database migrations and deploy continuation-capable API and worker processes before enabling delegation. In a distributed deployment, update every worker consuming the Runs queue. Use a compatible client that understands child approvals before opting conversations or Assistants in.

The usage-ledger migration can be rolled back and reapplied on an empty subagent schema.
It refuses rollback before changing any tables when retained subagent root records exist:
the older schema cannot preserve captured policies, usage settlement or budget-extension receipts.
Keep a compatible schema/runtime, or restore a verified pre-upgrade backup through the normal
maintenance procedure. Do not delete retained task history to force a rollback.

To stop new delegation, disable `runs.subagents.enabled` while leaving compatible workers running to settle accepted work. Existing history and cancellation remain available. Do not roll back to workers that cannot read active subagent continuation records. Wait for the active task trees to settle before removing this capability from an environment.
