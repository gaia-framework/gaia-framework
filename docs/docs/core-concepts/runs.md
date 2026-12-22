# Core Concept: Runs

:::note Multi-instance execution
Distributed deployments require BullMQ, Redis Run events, cancellation, sequences, live buffers,
and persistent PostgreSQL processing leases. API pods only accept and stream Runs; worker pods
execute them. A Run may be created, streamed, cancelled, and recovered through different replicas
without changing its durable identity. See
[Multi-Instance Backend](../deployment/multi-instance.md).
:::


A Run can delegate bounded work to durable [Subagents](./subagents.md). Each child has its own conversation and ordinary Runs, with recoverable progress reports, events, approvals and results. Open workers retain their context across later Runs in the same parent conversation; each assignment belongs to its actual active parent Run.
## Overview

A **Run** is a durable, auditable, replayable, and streamable unit of chat or workflow execution in the Gaia Framework.

Runs allow the system to:

- persist execution state and output
- expose status via polling
- expose live progress via SSE
- replay missed events after reconnect
- continue running even if a live client disconnects

A run is the canonical server-side record of assistant execution.

Every model offered for task Runs uses checkpointed execution. New Runs inherit
automatic context management unless the operator or caller selects `disabled`.
Both modes start with authorized conversation history. The provider adapter determines
whether an automatic Run can count and compact its input. Round and duration limits
default to unlimited. Persisted Runs retain their original settings.

See [Long-running Runs](./long-running-runs.md#history-and-compaction) for history,
context budgets, retained workspaces and upgrade guidance.

In the current architecture, runs are also the preferred execution primitive for assistant-bound conversations. An assistant is the durable identity and default configuration, a conversation is the durable thread, and a run is a single execution inside that thread.

---

## Run inspector

Open the actions menu on an assistant reply and choose **Inspect run** on the web,
Android, Windows or Apple clients. For work without a saved reply, use the Run status
action, including failed or cancelled Runs. Availability depends on server support. **Refresh** updates the snapshot while keeping expanded sections open. In a long
timeline, **Show all events** reveals the middle entries. The last entry stays visible in
the shorter view. **Inspect subagent** opens a child Run with its own usage and history.

The inspector reads saved execution metadata on demand. It works when OpenTelemetry is off.
The timeline orders records by creation time and shows each record’s current state. Elapsed
time includes queueing, pauses and approvals. An approval row shows the time from request to
decision when both timestamps exist. A tool row shows the recorded status. Its timestamp is
the first record of that invocation, so it cannot establish tool duration. Expand the
execution timings for measured intervals. When captured, the admission trace ID
under **Context and identifiers** identifies the initial request. To find the individual
worker attempts, choose **Copy Loki query** and [follow the Run in Grafana](../using-gaia/metrics.md#follow-a-run-in-grafana).

### Inspect a conversation

Choose **Inspect conversation** in the chat actions to compare retained turns. Select a turn to
inspect its timeline, then go back to compare it with its neighbors. On the web, **History**
compares the number of messages retained at admission. **Elapsed** compares completed turns,
including queueing and approval waits. Context tokens show the first retained prepared input
measurement where available. Later tool rounds can use different inputs. A missing count is
unknown, even if the provider reported a total for the entire run.

Each page covers up to 100 top-level runs, newest first. Page totals count owned descendants
once. Subagent usage is a subset. Tool requests include declines. Model switches compare
adjacent known top-level models within the page. The usage breakdown follows the model
on each reservation, including separate review models. Legacy reservations without attribution
stay in an unknown group. Page totals can change while a run is active. The API flags partial
results when a snapshot is missing or a page exceeds 700 descendants or 5,000 reservations.
Older pages cover additional top-level runs, not omitted descendants.

Expand **Configuration versions** inside a run to compare the admitted system instructions,
selected tool names, model settings and agent configuration for that account. These short
change markers exclude the transcript, tool arguments and results. They are comparison aids
within one account. They cannot reproduce a prompt, track changes inside a tool implementation
or identify a particular deployed build unless the reported release changes. Existing snapshots
keep their original markers through retries and have no backfilled markers after upgrade.

Clients discover support through `conversationInspectionEnabled` on
`GET /api/v1/runs/experience/config`. Use
`client.runs.getConversationInspection(conversationId, { before, signal })` or
`GET /api/v1/runs/conversations/{conversationId}/inspection`. Omit `before` on the first
request and pass the returned `nextBefore` to read older turns. Inaccessible chats and
unavailable cursors both return HTTP 404. Start again at the newest page if retention
removed a cursor.

### Reading the numbers

- **Approval wait** combines recorded request-to-decision intervals. Overlapping intervals
  count once. **Other time** includes everything outside those intervals, including queueing
  and retries. Work can continue in parallel during an approval. The breakdown appears only
  for finished Runs with measurable waits, valid timestamps and no record limit.
- The displayed model and counts of messages, tools and memory claims describe the saved
  input snapshot. Providers can subsequently adjust context. Auxiliary requests can use other models.
- The timeline shows model **reservations**. An entry establishes a budget hold, which can
  exist even if a provider request never completed.
- Token totals sum the available provider reports. Cached input and reasoning output are
  subsets. Missing counts remain unknown. A dash indicates that a value is unavailable.
- **Usage and cost** separates reported cost, estimated cost for other requests and
  reservations without pricing. Values use the deployment’s micro-units. Budget holds never
  increase displayed spending. Estimates use the captured rates when token pricing covers
  all usage. Consult your provider for final charges.
- The main timeline covers one Run and the latest 100 records per category. Tree totals
  add available descendant reservations once, separately from the selected Run's figures.
  The tree follows up to eight levels with at most 63 descendants and 500 descendant
  reservations. A partial tree is a lower bound on recorded usage. Parallel work overlaps.
- Execution timings show measured attempts, model calls, tool executions, preparation,
  context, memory, retries and delivery where available. Durations can nest. A media
  download inside a provider request is already included in its parent's duration.
  Do not sum the bars to derive elapsed time. A repeated-tool warning means at least
  four consecutive calls to the same tool in an attempt. Intentional batches can trigger it.
- Workers submit a bounded batch asynchronously. Refresh after completion to include late
  measurements. Inspection reads the latest ten batches, up to 200 operation intervals,
  plus the retained approval windows. Truncation, shutdown, storage outages and retention
  can all leave gaps. Missing evidence does not prove an action never occurred.
- Memory diagnostics show candidate counts and selection limits. Lexical and semantic
  results can overlap. A candidate count is not a count of distinct memories used by the
  model. Context utilization compares input tokens before preparation with available input
  budget. A value above 100% can precede successful compaction.

### Access and export

Authenticated owners can read `GET /api/v1/runs/{runId}/inspection` or use
`client.runs.getRunInspection(runId, { signal })` in the browser and Node SDKs.
The endpoint returns HTTP 404 for both missing and inaccessible Runs and keeps responses
out of browser caches. It omits prompts, transcripts, private reasoning, event payloads,
tool arguments and results. Copy identifiers and the Loki query only for authorized
operators. They identify an individual Run.

The owner can rate a finished Run. A later submission replaces that Run's rating.
A negative rating can include one fixed reason. Free-form comments are not accepted.
The API uses `POST /api/v1/runs/{runId}/feedback` and
`GET /api/v1/runs/{runId}/inspection/sample`. The Node and browser SDKs expose
`rateRun` and `getRunEvaluationSample`. See [turning ratings into regression cases](../using-gaia/agent-evaluations.md#review-a-rated-run).

**Export evaluation sample** downloads a local JSON file containing outcomes and available
measurements. The file omits identifiers and content, and assigns aliases to custom tools.
Review the sample for sensitive workflow patterns before adding it to a dataset. Exporting
does not execute tools, send the file to another service or replay the Run.

## Database Model

### `runs` Table

| Column            | Type      | Description |
|-------------------|-----------|-------------|
| id                | uuid      | Primary key (run ID) |
| conversationId    | uuid      | The conversation this run belongs to |
| triggerMessageId  | uuid      | The user message that triggered this run |
| userId            | uuid      | The user who owns this run |
| status            | string    | Run status: `queued`, `running`, `completed`, `failed`, `cancelled` |
| statusDetail      | string    | Optional temporary refinement of the current `status` |
| engineType        | string    | Execution engine type such as `native` |
| engineExecutionId | string    | Optional external execution ID |
| resultMessageId   | uuid      | Optional assistant message produced by this run |
| errorMessage      | text      | Optional error message if failed |
| errorCode         | string    | Optional stable, sanitized failure code |
| errorRetryable    | boolean   | Optional indication that a client may offer retry |
| cancelRequestedAt | timestamp | Optional time when explicit cancellation was requested |
| createdAt         | timestamp | Creation time |
| updatedAt         | timestamp | Last update time |
| completedAt       | timestamp | Completion time |

### `run_events` Table

| Column    | Type       | Description |
|-----------|------------|-------------|
| id        | uuid       | Primary key (event ID) |
| runId     | uuid       | Foreign key to `runs.id` |
| sequence  | integer    | Monotonic sequence number for ordering |
| type      | string     | Event type |
| payload   | json/jsonb | Arbitrary event payload |
| createdAt | timestamp  | Creation time |

`run_events` is the durable event history for a run.

### `run_processing_leases` Table

| Column        | Type      | Description |
|---------------|-----------|-------------|
| runId         | uuid      | Primary key and foreign key to `runs.id` |
| ownerId       | string    | Current process or worker that owns processing |
| acquiredAt    | timestamp | When the current lease was acquired |
| lastRenewedAt | timestamp | Most recent heartbeat time |
| expiresAt     | timestamp | When the lease becomes stale if not renewed |
| createdAt     | timestamp | Creation time |
| updatedAt     | timestamp | Last update time |

`run_processing_leases` stores temporary processing ownership.

It is an internal orchestration table, not a client-facing run concept.

### `run_execution_snapshots` Table

| Column    | Type       | Description |
|-----------|------------|-------------|
| runId     | uuid       | Primary key and foreign key to `runs.id` |
| payload   | json/jsonb | Immutable serialized internal execution payload for safe redispatch |
| createdAt | timestamp  | Creation time |
| updatedAt | timestamp  | Last update time |

`run_execution_snapshots` stores the immutable internal execution request used to start a run.

This is an internal durability detail so stale recovery can re-dispatch safely without changing the public API.

### `run_approval_requests` and `run_approval_checkpoints`

Tool approvals are modeled as a pause in the same run, not as a second run.

`run_approval_requests` stores the user-facing decision record for gated tool calls. It includes the run ID, checkpoint ID, batch hash, `gatedToolCalls[]`, status, and summary shown to the client. The gated-call list is intentionally smaller than the checkpoint: it contains only calls that need a user decision.

`run_approval_checkpoints` stores the internal OpenAI Responses continuation state needed to resume after approval. It stores only the continuation delta relative to the immutable `run_execution_snapshots` payload, plus every provider tool call from that turn in `toolCalls[]`. Each checkpointed call records its provider call ID, tool name, JSON-safe arguments, argument hash, approval status, execution status, summary, approval category, and terminal output or error when execution has completed. This avoids copying the entire provider message history for every approval.

The batch idempotency key is `approvalBatchHash`. Gaia computes it from the checkpointed provider batch shape, including provider call ID, tool name, argument hash, and whether each call requires approval. The unique `runId + approvalBatchHash` constraint prevents duplicate approval requests for the same provider turn.

Approval-aware Responses, Chat Completions, Google, Anthropic, and external-provider adapters use the shared checkpoint execution coordinator. Providers must explicitly support that contract; registering a provider does not by itself make its tool execution approval-safe.

### `tool_invocations` Table

Tool invocation history is modeled separately from provider continuation state.

`tool_invocations` stores GAIA-owned invocation records for tools executed during a run. Each record has a stable `toolInvocationId`, optional `messageId`/`contentItemId` projection identifiers, the run and conversation IDs, the GAIA tool ID/function name, status, sanitized display arguments/results, and short-lived provider references.

Provider call IDs such as OpenAI `call_...` IDs are not public content identifiers. They are stored only as provider refs so a resumable run can correlate provider tool outputs while it is active or waiting for approval. Run retention prunes those provider refs after terminal runs pass the configured `maintenance.tasks.runs.retention.toolInvocationProviderRefsMaxAgeMs` window. The GAIA invocation record and sanitized display projection remain available for audit/history.

Assistant messages may include ordered content items with `type: "tool_invocation"`. Those content items are client-display projections of `tool_invocations`; they are not provider input and must not be sent back to language models. The durable provider resume source remains `run_execution_snapshots` plus `run_approval_checkpoints`.

---

## High-Level Run Lifecycle

A typical run looks like this:

1. Client starts a run
2. Server creates a `runs` row
3. Server persists an immutable execution snapshot for recovery
4. Server emits and persists `run.created`
5. The run orchestrator dispatches execution
6. Processing ownership is acquired through the processing lease service
7. The run engine starts processing
8. Engine emits events such as:
   - `message.delta`
   - `message.reasoning_text.delta`
   - `message.tool_invocation.updated`
   - `message.completed`
   - `approval.required`
   - `run.completed`
   - `run.cancelled`
   - `error`
9. Each event is:
   - persisted to `run_events`
   - published to the `RunEventBus`
10. Clients either:
   - poll run status, or
   - connect to SSE for live updates
11. When processing finishes, the processing lease is released

If a provider tool-call batch contains any gated tool call, the engine persists a checkpoint for the whole provider turn, executes the non-gated calls, stores their terminal outputs or errors, emits `approval.required`, sets `statusDetail` to `waiting_for_approval`, and returns without completing the run. The SSE client treats this event as a pause for the gated calls, renders approval controls, and then calls either:

The ordering is intentional: `approval.required` is not emitted until all non-gated calls from that same provider batch have completed and their terminal outputs or errors have been written to the checkpoint. This means clients do not see an approval request while safe calls from the same batch are still executing. When an approval request is visible, any completed safe-call context is already durable and resume can reuse it without re-running those calls.

The `completedToolCalls` entries on `approval.required` include sanitized `displayArguments` for the arguments those already-completed calls used, plus `outputPreview` or `errorPreview` for the stored terminal result. Clients should use the sanitized argument display for user-facing inspection and treat result previews as collapsed context rather than as the execution input.

For clients that render full assistant history, `message.reasoning_text.done`, `message.intermediate.delta`, and `message.tool_invocation.updated` events update the current assistant response prefix with ordered display content. `reasoning_text` can appear before, between, or after tool activity, and a single assistant response may contain multiple reasoning-summary blocks. Clients should render each reasoning block independently in sequence rather than merging them into one aggregate section. Approval cards remain the actionable control surface for gated calls; `tool_invocation` content is the durable, replayable activity/history projection.

- `POST /runs/:runId/approvals/:approvalRequestId/approve`
- `POST /runs/:runId/approvals/:approvalRequestId/reject`

The backend records `approval.approved` or `approval.rejected`, persists and publishes the corresponding canonical `message.tool_invocation.updated` status, and re-dispatches the same saved run snapshot. Updates match the stored Run/provider-call identity, not a function name or batch position; completed safe calls are untouched. On resume, the provider adapter rebuilds provider state from the base snapshot plus the checkpoint continuation delta, then supplies one terminal tool output for every checkpointed provider call. Stored safe-call outputs are reused, approved gated calls execute once, and rejected gated calls receive rejected-tool outputs. The run continues with the same `runId`.

Tool display progression is `requires_approval -> approved -> executing -> completed | failed`, or `requires_approval -> rejected`. Clients label `executing` as **Running**. Approved means the server accepted the decision; Running is emitted only after the existing atomic execution claim and before handing execution to the tool. Fast operations do not receive artificial delays. Run cancellation/failure is independent of a tool outcome, which can remain uncertain after an interrupted external operation.

SSE, event replay, recovery snapshots, and conversation reload reconcile the original invocation/content IDs in place. Sparse status updates preserve arguments and results. Backward transitions and conflicting late terminal states are rejected; same-status updates can enrich details. Acknowledged approval submissions cannot become actionable again just because reconnecting fails. See [tool approval status](../using-gaia/tool-approval-status.md) for approval, progress and recovery behavior.

Before executing or reusing checkpointed tool outputs, Gaia recomputes every argument hash and compares it with the stored hash. A mismatch blocks resume before any new tool call executes. This binds the approval decision to the exact arguments shown to the user.

The decision audit record is intentionally compact. It records the approving or rejecting user, decision time, request source/client class, hashed request identifiers, gated provider calls, argument hashes, completed safe-call output/error hashes present at decision time, and any configured approval categories. It does not duplicate raw tool arguments or raw safe outputs in approval metadata.

GPT-Live spoken decisions enter this same Run service after current-user intent classification and
voice-session/request validation. They do not create a second Run or expose an approval tool to the
voice model. See [manual and spoken Live approvals](live.md#manual-and-spoken-approvals) for the
readback, consent binding, audit, uncertain-delivery handling and post-call UI flow.
Live also records bounded intake and submission reasons separately from the shared decision audit.
Its spoken acknowledgment reserves confirmed language for the Run service's successful return;
clarification, stale input, changed arguments and uncertain submission are distinct outcomes.
See [Live approval feedback and diagnostics](live.md#approval-feedback-and-diagnostics).

Checkpoint execution is also guarded against racy workers. Before executing a pending checkpointed tool call, Gaia atomically claims that provider call by moving it to `executing`. Terminal result writes are serialized through the DAO and cannot overwrite a previously stored terminal result unless the retry writes the exact same status, output, and error.

Resume output formatting is provider-owned. The approval resolver returns provider-call results, and the OpenAI Responses adapter formats them into `function_call_output` objects:

```ts
{
   type: "function_call_output",
   call_id: result.providerCallId,
   output: JSON.stringify(result.output),
}
```

This means the resumed provider input is effectively:

```ts
inputMessages = [
   ...baseMessages,
   ...checkpoint.continuationDelta,
   ...toolOutputs,
];
```

The test coverage for this flow includes: allowing batches with no gated calls, creating one checkpoint for mixed safe/gated batches, stable batch hashes, safe-call execution before approval, safe-output reuse on resume, approval resume output injection, hash-mismatch blocking, streaming approval events with gated calls and completed context, streaming allowed-batch continuation, and frontend rendering of gated calls plus completed safe context.

### Legacy interrupted run cleanup

New standalone task Runs use database-backed processing leases and recovery, even when
initial dispatch is inline. The legacy startup cleanup below applies only to historical
execution without recoverable checkpoints. It must not fail new checkpointed Runs simply
because their initial dispatch used the in-memory orchestrator.

The startup cleanup is controlled by:

```yaml
runs:
   inMemory:
      failInterruptedRunsOnStartup:
         enabled: true
         staleAfterMs: 60000
         batchSize: 100
```

`staleAfterMs` is the startup grace period. A run is considered stale only when its `updatedAt` is older than `now - staleAfterMs`. The cleanup only targets `queued` and `running` runs, skips runs paused for tool approval with `statusDetail: waiting_for_approval`, marks interrupted runs as `failed`, and appends a committed `run.failed` event so reconnect and recovery clients receive a terminal state.

Persistent recovery and processing leases decide whether checkpointed standalone or BullMQ Runs can be safely redispatched. Legacy snapshots are not upgraded during recovery.

### Client-side delivery pattern

For interactive clients, the preferred pattern is:

1. create a run
2. consume live run events over SSE
3. reconnect with replay if the SSE stream drops
4. fall back to polling only when SSE recovery fails repeatedly
5. read the canonical final result from `/runs/:runId/result`

For browser chat clients, there is one more practical requirement:

6. persist the pending `runId` locally for the active conversation so a page refresh, tab restore, or machine wake can re-check run state and restore the same “assistant is still working” UI until the canonical result is available

For account-scoped conversation-list freshness, first-party clients should also keep the shared `/session` websocket connected and subscribe to account-scoped user events there.

That channel is not a replacement for run streaming. The intended split is:

- `GET /runs/:runId/events` for active in-thread execution updates
- `/session` with `user_events.subscribe` for account-wide conversation metadata invalidation, including scheduled-task-originated activity in background conversations
- `GET /conversations` and `GET /conversations/:conversationId` remain the authoritative read APIs after an invalidation or reconnect

For `POST /runs`, that distinction is also the intended acceptance boundary:

- the run command should return once the trigger message, run record, and durable run execution state have been accepted
- `/session` conversation metadata events are freshness projections and may arrive shortly after the `202 Accepted` response
- clients should treat the thread reads and run APIs as authoritative even if the sidebar or conversation list is briefly behind

This is deliberate. Gaia does not require `conversation.metadata.updated` to be fully published before `POST /runs` returns.
The projection should usually follow very quickly, but it is not part of the run-acceptance contract.

Use the recovery snapshot to rebuild client state after reconnecting:

7. call `GET /runs/:runId/recovery` to hydrate the latest recoverable assistant state for that run
8. if the run is still active, either reconnect SSE with `after=latestSequence` or continue polling as a fallback

This gives the client a good interactive experience without making a live SSE connection the source of truth.

The run and result records remain authoritative even if the client disconnects or has to recover through polling.

## Developer View: Reconnect And Streaming Reads

From a developer perspective, there are two different read models in play during reconnect:

- the recovery snapshot read model exposed by `GET /runs/:runId/recovery`
- the ordered event log replay exposed by `GET /runs/:runId/events?after=`

They are intentionally separate because they answer different questions.

- `/recovery` answers: "what is the latest recoverable assistant state for this run right now?"
- `/events?after=` answers: "which durable run events happened after sequence N, and then what new live events arrive next?"

In practice, reconnect works like this:

1. the client restores the pending `runId`
2. the client calls `/runs/:runId/recovery` to rebuild the latest visible run state quickly
3. if the run is still active, the client reconnects SSE with `after=latestSequence`
4. the controller replays durable persisted events after that sequence
5. once replay is complete, the controller forwards new live events from the event bus

This split is deliberate. Recovery is a convenience read model. Event replay is the exact continuation mechanism.

### Discover active Runs

When a client has no retained Run ID, discover active work with
`GET /runs?conversationId=<id>&activeOnly=true&limit=10` (or
`runs.listRuns(conversationId, { activeOnly: true, limit: 10 })` in the SDK).
The server filters to `queued` and `running` before applying the limit, so an older
Run waiting for approval or clarification remains discoverable after newer terminal
Runs. Omit `activeOnly`, or use `false`, to include terminal history. Listings remain
scoped to the conversation owner; `limit` defaults to 50 and accepts 1–200.

### Why `GET /runs/:runId/recovery` and `GET /runs/:runId/events?after=` are separate

These two read paths solve different problems and intentionally do not rely on the same storage path.

- `GET /runs/:runId/recovery` returns a recovery snapshot for quickly rebuilding the latest recoverable assistant state
- `GET /runs/:runId/events?after=` returns the durable ordered event stream after a known sequence for live replay and SSE continuation

The recovery snapshot may use a projection for speed, but it must always fall back to replay from durable `run_events` when that projection is missing or stale.

The SSE continuation path is different. It replays persisted `run_events` after the requested sequence and then resumes live delivery. This means reconnect with `after=latestSequence` stays correct even if the recovery projection is lagging behind during an active stream.

### Streaming delivery and persistence {#streaming-flow-after-the-latency-optimization}

Speculative deltas can be published before durable persistence. Completion and terminal events wait for their durable append before publication.

For speculative streaming deltas, GAIA:

1. allocate the next monotonic run-event sequence
2. publish the event immediately to the live `RunEventBus`
3. mirror the event into a short-lived live buffer used by reconnect and recovery overlay
4. append the event durably to `run_events` in the background
5. acknowledge and remove that buffered live event once the durable append finishes

Early publication applies only to these speculative deltas:

- `message.delta`
- `message.intermediate.delta`
- `message.reasoning_text.delta`

For committed events such as `message.completed`, `run.completed`, `run.cancelled`, `run.failed` and terminal errors, GAIA:

1. flush any pending speculative-delta appends for the run
2. append the current event durably to `run_events`
3. enqueue projection catch-up in sequence order without blocking publication
4. publish the event live

This preserves the important correctness guarantees for reconnect and recovery:

- `run_events` remains the canonical durable source of truth
- `/events?after=` continues from durable history and overlays any still-buffered live events
- `/recovery` may observe projection lag during an active stream, but falls back to replay from durable `run_events` and overlays live buffered events when needed

The design tradeoff is explicit:

- delta-level UX stays as close to provider latency as possible
- `message.completed` waits for durable event-log commit, not for projection catch-up or run settlement
- run-level durable settlement can finish slightly later

That is a deliberate separation between live assistant UX and backend durable completion, not a change to the external runs contract.

The waiting now happens in the right place:

- Gaia waits for durable ordering and durable truth
- Gaia does not wait for projection freshness

### Event Semantics

The three most important event meanings are different on purpose.

- speculative delta event: a low-latency live update that may briefly outrun durable storage during active streaming
- committed boundary: an event that is not published until the corresponding durable `run_events` history has been written
- settled boundary: a terminal committed boundary that also means the run lifecycle has durably reached its terminal state

In practice, that means:

- `message.delta`, `message.intermediate.delta`, and `message.reasoning_text.delta` are speculative live events
- `message.completed` is a committed message-level boundary
- `run.completed`, `run.cancelled`, and `run.failed` are settled run-level boundaries

Committed does not mean “every downstream system is fully caught up”. It means Gaia has secured the authoritative durable truth for that boundary before publishing it.

So for `message.completed`, committed means:

- the ordered `run_events` log has been durably written through that message boundary
- replay after reconnect will include that boundary from durable history
- clients can treat the assistant message as real, not provisional

It does not mean:

- the recovery projection has already finished catching up
- the run itself is terminal
- every asynchronous read model or side effect is done

That distinction is what keeps the UX fast without making the event semantics fuzzy.

Gaia observes these streaming boundaries without logging every provider delta. The default
`observability.streamTracing.mode: aggregate` collects bounded in-process counters and timing
samples, then emits one debug window per second and one terminal Run summary. This keeps
`LOG_LEVEL=debug` useful without placing console or file writes between provider receipt and SSE
delivery.

Use `mode: sampled` for short investigations that need sanitized sequence-level examples. Samples
contain only Run identity, sequence, event category, transport, stage, byte count, and timing; they
never contain generated text, reasoning, tool arguments, or event payloads. Sampling and tracked
Run state are bounded by `maxSamplesPerWindow` and `maxTrackedRuns`. `mode: off` disables this
recorder. The legacy `observability.debug.streamTiming.enabled` setting remains accepted as a
deprecated alias for bounded sampled tracing and no longer restores per-event logging.

```yaml
observability:
  streamTracing:
    mode: aggregate # off | aggregate | sampled
    intervalMs: 1000
    sampleRate: 0.01
    maxSamplesPerWindow: 64
    maxTrackedRuns: 256
```

### Still-Buffered Live Tail

The “still-buffered live tail” is the short suffix of speculative live events that a client may have already seen, but that have not yet finished durable append.

Example:

1. Gaia publishes `message.delta` sequence `41` live immediately.
2. The client receives it over SSE.
3. Durable append for sequence `41` is still in flight.
4. The SSE connection drops.

At that instant, sequence `41` is part of the still-buffered live tail.

That is why Gaia keeps a short-lived live buffer in addition to durable `run_events`:

- durable replay remains authoritative
- the live buffer can bridge the tiny gap between immediate publication and durable append
- once append succeeds, that buffered suffix is acknowledged and removed

If Redis is enabled, that short live tail can be bridged across instances for a reconnect window. If Redis is not enabled, the same behavior still works inside the current process, but the volatile tail is not cross-instance durable.

### Developer flow for one streaming delta

The following is the important internal hot path for a single streamed text delta:

1. the provider emits a stream chunk
2. `LLMExecutionService` normalizes that provider chunk into a Gaia run event shape
3. `NativeRunEngine` allocates the next monotonic sequence for the run event
4. `NativeRunEngine` publishes the delta live immediately
5. `NativeRunEngine` mirrors that delta into the short-lived live buffer
6. `NativeRunEngine` appends the delta to durable `run_events` in the background
7. `NativeRunEngine` queues projection catch-up instead of awaiting it inline
8. `RunEventBus` fans the event out live
9. `RunsController` writes the event to the SSE response for connected clients

These live delta events are provisional until durable append catches up.

For `message.completed`, Gaia treats the event as a message-level committed boundary. The event is published only after all prior events for that message are durably recorded and the `message.completed` event itself is durably appended. Gaia still does not wait for projection catch-up or terminal run settlement before publishing it.

When `message.completed.message.id` is present, it is the same durable assistant message ID returned by `GET /runs/:runId/result` and by terminal `run.completed.resultMessageId`. Clients that also read `/result` should reconcile that terminal payload onto the existing live assistant row by message ID instead of appending a second assistant message. `/result` remains the canonical terminal read for final content and persisted sequence.

For `run.completed`, the flow is stricter because it represents durable run settlement rather than message-level completion. The event is published only after final result persistence and terminal run settlement are durably secured.

That split is what keeps recovery snapshots and canonical terminal state coherent without forcing users to pay run-settlement latency before the final assistant message becomes usable.

### Run/Event Guarantees

Gaia relies on the following platform rules.

- live delta events are provisional and may briefly lead durable storage
- committed boundaries never publish ahead of durable truth
- `message.completed` is a committed message-level boundary
- `run.completed`, `run.failed`, and `run.cancelled` are terminal durable run-settlement boundaries
- projections may lag and are never authoritative
- recovery truth comes from durable `run_events`, not from projection freshness
- reconnect continues from durable replay first and overlays a short live-tail buffer only when available
- `/result` is the canonical settled run outcome, not a replacement for the event log as truth

### Event Taxonomy

Gaia should treat event naming as a stable contract, not just a transport detail.

The currently supported families are:

| Family | Current event names | Delivery contract | Client meaning |
|-----------|-------------|-------------|-------------|
| `run.*` | `run.created`, `run.cancel_requested`, `run.completed`, `run.cancelled`, `run.failed` | durable events only; terminal run events are settlement boundaries | initialize run state, show cancelling state, or stop the stream on terminal status |
| `message.*` | `message.delta`, `message.intermediate.delta`, `message.reasoning_text.delta`, `message.reasoning_text.done`, `message.intermediate.completed`, `message.tool_invocation.updated`, `message.completed` | delta events are speculative; non-delta message events are committed after durable append | build partial assistant output, optional progress stream, optional reasoning stream, sanitized tool activity, then finalize message state |
| `tool` | `tool_call` | committed provider tool-call notification after durable append | show that the model invoked a tool; do not treat it as terminal |
| `error` | `error` | durable terminal failure signal | stop the stream and surface the failure reason |

Two implementation details matter here:

- the recovery projection folds `message.delta`, `message.intermediate.delta`, `message.intermediate.completed`, `message.tool_invocation.updated`, `message.reasoning_text.delta`, `message.completed`, `run.completed`, `run.cancelled`, `run.failed`, and `error`
- `partialMessage.voice`, when present, identifies the original Live session/task from the persisted execution input. Keep its canonical message ID and voice-task presentation when hydrating unfinished output; a recovered voice tool is not a new ordinary chat response. Older readers may ignore this additive metadata.
- `partialMessage.contentItems` is the authoritative recovery source for ordered assistant output; there is no `partialMessage.text`
- assistant answer text is represented by `TextContentItem` entries in `contentItems`, so `text`, `reasoning_text`, `intermediate_text`, and `tool_invocation` items can all be replayed or replaced independently without disturbing adjacent display items
- text item finality is not inferred from item type or position; clients use `message.completed`, `/result`, and terminal run events to decide when the assistant answer is settled
- GAIA-owned display item IDs use stable prefixes: `gaia_text_1`, `gaia_reasoning_1`, `gaia_intermediate_1`, and `gaia_tool_invocation_<derived-id>`; tool invocation domain IDs remain separate as `toolInvocationId: "ti_<derived-id>"`

For a tool-using response, the durable assistant content should keep the sequence the provider produced, for example:

```ts
[
   { type: "reasoning_text", text: "I should gather safe context before asking for approval." },
   { type: "intermediate_text", contentItemId: "msg_1", text: "Checking the first source." },
   { type: "tool_invocation", toolInvocationId: "ti_1", contentItemId: "gaia_tool_invocation_1", status: "completed", functionName: "lookup_source" },
   { type: "intermediate_text", contentItemId: "msg_2", text: "Checking the second source." },
   { type: "tool_invocation", toolInvocationId: "ti_2", contentItemId: "gaia_tool_invocation_2", status: "requires_approval", functionName: "approval_required_lookup" },
   { type: "text", contentItemId: "gaia_text_1", text: "Here is the answer." },
]
```

That shape is the canonical terminal `Message.content`, not a frontend-only reconstruction. `reasoning_text` is optional because not every provider emits a reasoning summary, but when it exists during streaming or in a recovery snapshot it must be preserved into the final assistant message. `intermediate_text` and `tool_invocation` are display-only history and must never be sent back to providers as model input.

Approval resume has one extra invariant: the resumed run must rebuild its assistant display prefix from ordered `partialMessage.contentItems`. Recovery snapshots do not expose separate `reasoningText` or `intermediateText` aggregate fields; those would duplicate ordered content and can drift. This keeps live stream rendering, refresh recovery, approval resume, run reconnect, partial cancelled/failed output, and the persisted final message aligned on the same content model.

Future families should keep the same default rule set:

- use namespaced event families such as `tool.*`, `artifact.*`, `approval.*`, or `system.*`
- default new events to committed-after-durable-append unless the docs explicitly mark them as speculative
- reserve speculative delivery for high-frequency deltas where replay already has a durable catch-up path

### Run Event Observability

Gaia now exposes two direct lag histograms for the streaming boundary itself:

- `run_event_live_publish_to_durable_append_ms`: the speculative live-tail window for events that publish before durability, currently the high-frequency delta families
- `run_event_append_to_projection_ms`: how long it takes an incrementally applied event to catch the recovery projection up after durable append

Use those together with the existing projection counters:

- `run_recovery_projection_gaps_total`
- `run_recovery_projection_write_failures_total`
- `run_recovery_projection_refresh_total`

That gives you a clean split between three distinct problems:

- live-tail durability lag
- projection freshness lag
- projection correctness failures or gaps

---

## Conversation Activity Semantics

Conversation ordering and future notification policy are intentionally derived from durable conversation activity metadata rather than from transient UI state.

The `conversations` row now carries three related fields:

- `createdAt` — immutable conversation creation time
- `lastActivityAt` — the latest durable, user-visible activity time for that conversation
- `lastActivityType` — the kind of latest durable activity

The currently used activity kinds are:

- `user_message`
- `assistant_message`
- `scheduled_task_message`
- `system_message`

### What updates conversation activity

Conversation activity is updated only when Gaia persists a durable, user-visible message into the conversation.

That includes:

- interactive trigger messages persisted when a user starts a run
- assistant result messages persisted when a run completes
- cancelled partial assistant output when cancellation materializes a durable assistant message
- scheduled task messages persisted into a conversation
- scheduled run trigger messages persisted by the scheduler
- scheduled run result messages persisted when the scheduled-origin run completes

That explicitly does **not** include:

- streaming deltas
- typing indicators
- run status changes by themselves
- retries
- websocket delivery attempts
- email delivery attempts
- recovery mechanics

This keeps `lastActivityAt` stable, durable, and aligned with visible conversation history instead of transport noise.

### Why scheduled activity uses `scheduled_task_message`

Some scheduled flows persist messages whose stored role may look like a normal chat role.

For example, a scheduled run trigger may be stored as a `user` message because it acts as the trigger input for the run engine.

However, the activity classification is not trying to answer only “what chat role did the stored message have?”. It is trying to answer “what kind of conversation activity happened for recency and notification policy?”.

So scheduled-origin conversation activity is explicitly classified as `scheduled_task_message`, including:

- scheduled task message-mode output
- scheduled run trigger messages
- scheduled run result messages

That keeps future notification policy automation-aware instead of merely role-aware.

### Sidebar ordering

Clients should sort conversations by:

1. `lastActivityAt DESC`
2. `createdAt DESC`

The frontend may optimistically update local ordering immediately when a visible message is sent or finalized, but the durable source of truth remains the stored conversation activity fields.

## Conversation Participation And Read State

Phase 1 unread state is intentionally separate from conversation activity.

Conversation activity answers:

- what thread changed most recently?
- what kind of durable activity happened?

Participant read state answers:

- which internal user participates in the thread?
- how far has that user read through the durable message history?

### `messages.sequence`

Persisted messages now carry an optional `sequence` field.

- for conversation-bound messages, Gaia assigns `sequence` on save
- the value is monotonic within a conversation
- unread logic uses this durable ordering instead of timestamps

This is distinct from message `timestamp`.

- `timestamp` is when the message was created or persisted
- `sequence` is the durable in-thread ordering key used for read cursors and history comparisons

The system does not use streaming chunk order for unread state.
Unread is derived only from persisted message records.

### `conversation_participants`

`conversation_participants` defines who participates in a conversation.

Phase 1 intentionally keeps this narrow:

- `participantType` exists now to define the long-term extension seam
- only `user` is supported in Phase 1
- assistants are not participants yet
- `conversation.assistantId` remains the durable assistant binding for the thread

For every newly created conversation, Gaia also creates the owning user participant row.

### `conversation_participant_state`

`conversation_participant_state` stores the per-user read cursor.

The key fields are:

- `lastReadMessageSequence`
- `lastReadAt`

Unread is computed with a simple rule:

- a conversation is unread for a participant when the latest persisted visible message sequence is greater than that participant's `lastReadMessageSequence`

### Read advancement rules

Gaia advances the read cursor only on trusted read signals.

Phase 1 trusted read signals are:

- explicit mark-read from a Gaia client
- opening and hydrating an active conversation in the web client
- inbound human messages from a linked external channel such as Discord

Gaia does not advance read state on:

- assistant delivery success
- websocket delivery success
- push delivery success
- transport retries
- scheduled execution bookkeeping

This is intentional.
Delivery is not the same thing as read.

### External channel rule

For channels like Discord, Gaia usually cannot know when the user explicitly read the assistant reply.

So Phase 1 uses a conservative rule:

- inbound human channel message counts as implicit read-through for that conversation owner
- outbound assistant delivery does not count as read

That means a Discord-backed conversation behaves like this:

1. the user sends a message to the Discord bot
2. Gaia persists that inbound user message and advances the owner's read cursor through that message sequence
3. Gaia persists a later assistant reply
4. the reply is unread in Gaia until the user explicitly reads it in a Gaia client or sends another inbound human message on that linked thread

This keeps unread state conservative and transport-agnostic.

### Client flow

Phase 1 client behavior is:

1. list conversations ordered by `lastActivityAt DESC`, then `createdAt DESC`
2. hydrate `lastReadMessageSequence`, `latestMessageSequence`, and `hasUnread`
3. show a sidebar unread indicator when `hasUnread` is true
4. when the active conversation is opened and its persisted tail is known, call mark-read through the latest visible sequence
5. clear the unread indicator locally immediately, then confirm with the backend

This gives web, desktop, and mobile clients a canonical unread model without coupling unread state to live transport delivery.

### Browser client integration pattern

For browser chat clients, the simplest correct unread design is:

1. treat conversation list activity updates and read transitions as separate concerns
2. allow background activity to update `lastActivityAt`, `lastActivityType`, and `latestMessageSequence`
3. do not advance `lastReadMessageSequence` during those background or live activity updates
4. advance read only when the active conversation view has a known persisted visible tail
5. send mark-read using the highest known persisted visible sequence for that active conversation

In practical frontend terms, that means:

- message send paths can update activity immediately for optimistic ordering
- run completion and recovery paths can update `latestMessageSequence` when the final persisted assistant message sequence is known
- the active conversation page should be the explicit read boundary
- side-effect surfaces such as input handlers, recovery handlers, and sidebar helpers should not all call mark-read independently

This avoids duplicate `/read` requests and avoids the common bug where a background conversation is incorrectly marked read just because its activity changed while another thread was open.

### Explicit read semantics

Gaia expects clients to send explicit mark-read only for persisted visible message state.

The important rule is:

- send `/conversations/:id/read` only when the client can point to a concrete persisted message sequence that is visible to the user in the active conversation

That means clients should not call mark-read for:

- speculative streaming deltas
- transport delivery success
- run creation
- conversation reorder-only activity
- background thread completion while another thread is active

The backend also protects this boundary now:

- explicit `readThroughSequence` is clamped to the latest persisted message sequence for that conversation
- outbound conversation DTOs normalize impossible stored state where `lastReadMessageSequence` is greater than `latestMessageSequence`

So even if a client overstates the requested cursor, unread truth remains bounded by durable history.

### Canonical frontend flows

The intended behavior for a first-party Gaia web client is:

1. user sends a message in conversation A
2. Gaia persists the user message and implicitly advances the owner's read cursor through that user message sequence
3. assistant output later persists in conversation A and raises `latestMessageSequence`
4. if conversation A is active and its persisted tail is visible, the client sends a single explicit mark-read through that latest visible sequence
5. if conversation A is not active, `hasUnread` remains true until the user opens conversation A and hydrates its persisted tail

After refresh, a correct client should therefore see:

- already-opened and read conversations with `lastReadMessageSequence === latestMessageSequence` and `hasUnread === false`
- unopened conversations that received later assistant output with `latestMessageSequence > lastReadMessageSequence` and `hasUnread === true`

For the full first-party client runtime flow across web, desktop, and mobile, see [conversation-state.md](conversation-state.md).

That document covers:

- account-scoped conversation list hydration
- account-scoped user-event invalidation handling over `/session`
- active-thread persisted tail hydration
- explicit `/conversations/:id/read` timing
- scheduled-task conversation activity and unread reconciliation


---

## Assistant-bound Conversations

Assistant usage in the run system follows a three-part model:

- Assistant: durable agent identity and default configuration
- Conversation: durable thread and memory boundary
- Run: a single execution within that thread

### Why `conversation.assistantId` exists

When a conversation is associated with an assistant, the conversation stores `assistantId` so the thread has a durable agent identity.

That is intentional and preferred for assistant-style systems because:

- the thread itself knows which assistant it belongs to
- each run does not need to restate assistant identity from scratch
- assistant conversations behave like stable long-lived threads instead of stateless one-off requests
- conversation snapshots can preserve execution stability even if the assistant definition changes later

This is generally a better default than passing `assistantId` only at run-creation time.

### Assistant configuration flow

When a conversation is created with an assistant:

1. the backend resolves the assistant
2. the conversation stores `assistantId`
3. the conversation snapshots its model, thread personalization, and tool defaults

When a run is later created for that conversation, the backend loads the current Assistant identity
and composes it with the selected invocation or Conversation customization.

The current resolution order is:

- model:
   - explicit run request model
   - conversation model
   - assistant model fallback
- instructions:
   - current Assistant identity when bound
   - prompt-generated, explicit request, Conversation, or eligible user-global customization
   - bundled framework default only when neither identity nor customization exists
- tools:
   - explicit run request tools
   - conversation tool snapshot
   - assistant tool fallback

After instruction resolution, the authenticated user's adaptive memory baseline is appended as bounded contextual data and the final message history is trimmed to fit the model context window. The resulting provider-neutral instructions string is stored in the run snapshot for deterministic recovery; recovery never silently reselects a newer baseline.

### Assistant Conversations And Runs

Assistant execution uses the same Runs architecture as ordinary Conversations:

1. create or use a conversation already bound to an assistant
2. create a run for that conversation
3. let `RunAppService` prepare assistant-aware execution context
4. let `RunEngine` execute the run and emit durable events

There is no separate Assistant chat execution route. This keeps Assistant interactions aligned with
the durable Run architecture while preserving stable Conversation ownership through
`conversation.assistantId`. Current Assistant instructions are resolved for each new Run, while the
fully composed instructions in an existing Run snapshot remain immutable for recovery.

---

## Backend Architecture Overview

Runs are implemented as a small pipeline of backend responsibilities.

### `RunsController`

The controller exposes the HTTP API.

Its responsibilities are to:

- accept run creation requests
- return run state and result data
- return recovery snapshot data for reconnecting clients
- expose the SSE event stream endpoint
- validate that the current user can access the run

The controller does **not** execute the run itself.

### `RunAppService`

The application service coordinates the use case.

Its responsibilities are to:

- validate and normalize input
- create the trigger user message if needed
- create the `runs` record
- persist the immutable execution snapshot used for durable redispatch
- choose execution settings
- dispatch execution through the run orchestrator

This is the layer that turns an incoming API request into a durable run.

It is also the correct layer to expose run-centric read models, such as a recovery snapshot that is derived from durable `run_events` without moving replay logic into controllers.

### `RunOrchestrator`

The run orchestrator decides **how a run starts executing**.

Its responsibilities are to:

- accept a prepared run execution request
- choose the dispatch mechanism for the current deployment mode
- either start execution immediately in-process or enqueue execution for a worker
- return an orchestration-specific execution identifier when one exists

The orchestrator does **not** contain run business logic.

That separation is intentional:

- `RunOrchestrator` decides how execution is dispatched
- `RunEngine` performs the actual run lifecycle

This allows Gaia to change orchestration strategies later without changing the public runs API or the core execution logic.

### `RunProcessingLeaseService`

The run processing lease service decides **who currently owns the right to process a run**.

Its responsibilities are to:

- grant temporary exclusive processing ownership
- renew that ownership while processing is still active
- signal the worker to stop cooperatively if the lease is lost
- release ownership when processing ends
- prevent duplicate execution by multiple owners at the same time

This service is not responsible for dispatching or running the business logic of the run.

That separation is intentional:

- `RunOrchestrator` decides where execution starts
- `RunProcessingLeaseService` decides who may currently process it
- `RunEngine` performs the actual execution

### `RunEngine`

The run engine performs the actual run lifecycle.

Its responsibilities are to:

- move the run through statuses such as `queued`, `running`, and terminal states
- call the chat execution layer
- persist emitted run events
- publish live events to the event bus
- keep terminal result persistence idempotent
- write the final assistant message reference back to the run

The native implementation is the default engine. A different engine, such as Temporal, can be added later behind the same contract.

For streaming runs, `RunEngine` is also the component that enforces the most important correctness rule in the system:

- append durable `run_events` before publishing them live

That rule is what makes SSE reconnect, replay, and recovery safe even when live delivery is optimized.

### `LLMExecutionServiceImpl`

This layer performs the actual assistant request.

Its responsibilities are to:

- call the provider in streaming or non-streaming mode
- normalize provider output into Gaia run events
- return the final assistant output in a consistent format

This keeps the run system and the provider integration separate.

### Conversation and intermediate content context

Stored chat messages represent conversation turns. A `Message` is the response container for one user or assistant turn, and each `ContentItem` is an ordered piece produced during that turn. Assistant progress output emitted before the final reply, such as OpenAI Responses commentary-phase text, is stored as ordered content items with `type: "intermediate_text"` inside the assistant message.

For a long-running assistant operation, the durable shape should stay grouped as one assistant message:

```ts
{
   role: "assistant",
   content: [
      { type: "intermediate_text", text: "I am going to check the approval tools." },
      { type: "tool_call", /* sanitized display metadata only */ },
      { type: "tool_result", /* sanitized display result only */ },
      { type: "text", text: "Done." },
   ],
}
```

Use `intermediate_text` for user-facing progress/commentary, `reasoning_text` for reasoning summaries attached to the response, and `text` for the final answer. Tool activity that is displayed in message content must contain only backend-sanitized display arguments or results. Raw tool arguments, raw results, credentials, checkpoints, and execution state belong in run/tool-call/internal storage, not in `Message.content`.

Clients may show `intermediate_text` when the user enables intermediate/progress messages, but these content items are display-only and are not part of future model input.

The model-input flow intentionally removes intermediate content before provider dispatch:

1. The message DAO removes `intermediate_text` content from normal conversation history queries. Clients that want to display progress history must explicitly request `includeIntermediate=true`.
2. `RunAppServiceImpl` and scheduled Run dispatch paths append the new user message and call `MessageContextService.trimToContextLimit(...)`.
3. `MessageContextService` strips `intermediate_text` before token counting and trimming.
4. `LLMExecutionServiceImpl` receives the already-trimmed context and applies the same content filter once more at the provider-dispatch boundary. This protects internal execution callers without pushing policy into every provider adapter.
5. Provider adapters map the messages they are given into provider-specific wire formats. They should not reimplement GAIA transcript policy.

Keeping the filter in the shared context-preparation path avoids duplicating the same rule in every provider adapter and keeps provider integrations agnostic. Provider adapters are responsible for transport shape, tool-output formatting, provider-specific streaming conversion, and provider-specific response parsing. They should not decide which stored GAIA messages belong in future model context.

This is also a performance choice. The normal path applies one storage-level filter, one in-memory context filter before token counting, and one cheap centralized guard before provider dispatch. Adding the same filter inside every provider adapter would add repeated work and make the policy easier to drift without meaningfully improving the Run path.

If a future internal caller bypasses Run preparation and calls `LLMExecutionServiceImpl` directly, the execution service still removes display-only content before calling the provider. New entry points must use Run preparation so token counting, trimming, immutable snapshots, authorization, and model-context policy stay consistent.

### Media-bearing Runs

Run media uses the server Media registry rather than embedding bytes or storage locations into Run
state:

1. `RunAppService` creates the Run ID before storing new request media, giving retries a stable
   content-addressed object path.
2. New URL/data media is validated and registered; an existing `mediaId` is accepted only when it is
   owned by the authenticated user.
3. The trigger Message, immutable execution snapshot, queue payload, and durable events store only
   canonical `{ type, mediaId }` content. Their `media_references` rows commit with the owner JSON.
4. `NativeRunEngine` resolves the canonical ID into a bounded data URL immediately before provider
   inference. That representation remains in memory and is never written back to the snapshot or
   Conversation cache.
5. Live non-delta events, recovery, terminal results, and hydrated Messages resolve the same ID into
   `mediaId + url + urlExpiresAt`. Clients refresh an expired URL by Media ID rather than creating a
   second Message or media row.

Text/reasoning deltas bypass media processing, so this lifecycle does not add object-storage or
signing work to the streaming hot path. Required media fails before canonical persistence when
storage is disabled or unavailable; text-only Runs continue normally. See
[Object Storage](./storage.md) for supported formats, providers, Library policy, and orphan cleanup.

### `RunEventBus`

The event bus is only for live fan-out.

Its responsibilities are to:

- deliver newly created events to active SSE subscribers
- support in-memory delivery for single-instance deployments
- support Redis-backed delivery for multi-instance deployments

Durability still comes from the database, not from the event bus.

That distinction matters operationally:

- if a live subscriber misses an event, it can still recover from persisted `run_events`
- if the event bus is fast, the UI gets better latency
- if the event bus is slow or a subscriber disconnects, correctness is still preserved because the database is authoritative

### Current delivery behavior by mode

In-memory mode already delivers directly to same-process listeners when an event is published.

Redis mode now does two things:

- it dispatches immediately to same-process listeners through a local fast-path
- it still publishes to Redis for other processes to receive

Redis payloads include a per-process source identifier so the publishing process can ignore its own echoed pub/sub message and avoid duplicate delivery to local listeners.

This keeps local SSE latency low without changing multi-instance behavior.

### Why the fast-path exists

Before the optimization, a same-process SSE subscriber in Redis mode effectively waited for the Redis publish round-trip even though the publisher and the subscriber were in the same backend process.

The fast-path removes that unnecessary wait:

- same-process listeners get the event immediately
- Redis still propagates the event to other processes
- self-echo from Redis is ignored so local listeners do not receive duplicates

This is a latency optimization only. It does not change the durability model.

### Why the projection update moved off the delta hot path

Before the optimization, each delta waited on three different kinds of work in sequence:

1. durable event append
2. projection update
3. live publish

The projection update is useful for fast recovery reads, but it is not the source of truth.

So Gaia now treats projection freshness and event durability differently:

- durability remains synchronous and required before live publish
- per-delta projection freshness is allowed to lag slightly
- non-delta events flush that lag before publishing

That is the design reason the system can be faster without becoming less correct.

### Why this is a good design, but not the final scaling end-state

This design is strong for a real-world assistant system because it keeps correctness and responsiveness separate:

- `run_events` is the durable source of truth
- the event bus is only live fan-out
- recovery snapshots are a read optimization, not the authority

There are still longer-term tradeoffs to understand:

- Redis pub/sub is best-effort fan-out, not a durable broker. If a subscriber is offline, Redis pub/sub does not retain those transient live messages for later delivery.
- If Gaia eventually needs stronger cross-instance delivery guarantees at very large scale, the live bus may move to a durable stream or queue technology while keeping `run_events` as the canonical audit trail.
- Recovery projection lag is acceptable because recovery can replay durable `run_events`, but if recovery-read traffic becomes very high, Gaia may later want a more formal freshness policy, background catch-up policy, or stronger projection SLOs.

Those are scaling refinements, not correctness gaps in the current design.

---

## Execution Modes

Gaia supports multiple run execution modes behind the same public runs API.

## Updated Internal Flow

The public runs API remains the same, but the internal execution flow is now more explicit.

### Shared flow in all modes

In both in-memory and BullMQ modes, Gaia now follows the same internal stages:

1. create the durable `Run`
2. persist the immutable execution snapshot
3. persist and publish `run.created`
4. dispatch execution through `RunOrchestrator`
5. acquire processing ownership through `RunProcessingLeaseService`
6. execute the run through `RunEngine`
7. persist and publish run events as execution progresses
8. persist the final result and terminal run status
9. release processing ownership

This keeps the architecture consistent across environments. Only the implementation behind each stage changes.

## Production Control Layer

Run admission and backpressure controls limit concurrent execution while preserving durable queued work.

### Always accept, then regulate internally

The API still accepts new runs quickly and returns `202 Accepted`, but the backend no longer treats immediate execution as mandatory.

When queue pressure crosses configured thresholds, Gaia can:

- persist the run normally
- emit `run.created` normally
- keep the run in `queued` status
- mark the internal `statusDetail` as `queued_backpressure`
- defer immediate dispatch until recovery or workers have room again

Accepted Runs remain queued durably when workers or providers reach their configured capacity.

### Queue-pressure deferral

The intake policy can inspect the interactive queue and defer dispatch when any configured threshold is exceeded, such as:

- interactive queue depth
- active interactive execution count
- oldest queued run age

Deferred runs remain durable and recoverable. Recovery will later re-dispatch `queued_backpressure` runs through normal interactive dispatch; they do not enter recovery-only processing.

Once that redispatch happens, Gaia clears the `queued_backpressure` `statusDetail` before the run proceeds so the stored run state does not keep stale queue-pressure metadata.

### Bounded execution

Runs can also have a configurable execution time budget.

If a run exceeds `queues.registry.runs.execution.maxDurationMs`, Gaia aborts the active provider request and marks the run as failed with an execution-timeout reason.

This protects:

- backend worker capacity
- provider concurrency budgets
- long-tail stuck executions

If `queues.registry.runs.execution.maxDurationMs` is not set, Gaia does not apply a hard execution timeout. That lets operators choose between unbounded runs and an explicit large cap measured in milliseconds.

### Run status detail semantics

Gaia keeps `status` as the primary client-facing lifecycle state and uses `statusDetail` only as an optional temporary refinement of that status when the current run needs extra explanation.

Current run status details are intentionally narrow:

- `queued_backpressure`: the run was accepted durably but dispatch was deferred because intake pressure crossed configured thresholds
- `cancelling`: a cancel request has been persisted for an active run and Gaia is waiting for execution to stop cleanly

Gaia clears `statusDetail` whenever the run leaves that transient condition, including when a deferred run is re-dispatched, when a worker starts execution, and when a run reaches any terminal state.

### In-memory orchestration

In-memory orchestration is the simplest mode.

In this mode:

- the API process creates the run
- the in-memory run orchestrator calls the run engine directly
- the same backend process executes the run
- an in-memory processing lease prevents accidental duplicate local execution

So the full lifecycle happens inside one backend process, but still follows the same conceptual stages of dispatch, lease acquisition, execution, event publishing, and lease release.

This is useful for:

- local development
- simple single-process deployments
- tests and debugging

However, it is **not** durable across process crashes or restarts.

### BullMQ orchestration

BullMQ orchestration is the durable background execution mode.

In this mode:

- the API process creates the run
- the BullMQ run orchestrator routes new work through a scheduling policy
- fresh user-triggered runs are dispatched to the `interactive` run class
- stale recovered runs are dispatched to the `recovery` run class
- a separate run worker process picks up the job
- the worker process executes the run engine
- the `interactive` and `recovery` classes can each have their own reserved concurrency
- a durable processing lease ensures only one active worker owns processing for that run at a time
- a recovery loop can re-dispatch recoverable runs from `run_execution_snapshots`

So the lifecycle is split across processes:

- the API process owns run creation and dispatch
- the worker process owns active execution
- the event bus connects active execution back to live SSE subscribers

This is useful for:

- long-running assistant work
- tool-heavy or workspace-heavy execution
- production deployments that need durable dispatch
- keeping execution independent from the HTTP request lifecycle

From the client side, the runs API stays the same. The difference is only where execution happens.

### Why both modes exist

Gaia supports both because different environments need different trade-offs:

- in-memory mode favors simplicity
- BullMQ mode favors durability and operational separation

In both cases, Gaia uses the same run engine and the same public runs API. Only the internal dispatch and ownership mechanics change.

### Trade-offs: In-memory vs BullMQ

| Dimension | In-memory | BullMQ |
|----------|-----------|--------|
| Setup complexity | Lowest | Higher |
| Requires Redis | No | Yes |
| Requires separate `worker:runs` process | No | Yes |
| Execution location | API/backend process | Worker process |
| Durable dispatch across crashes/restarts | No | Yes |
| Survives API process restart mid-run | No | Usually yes, with durable queue and lease-based ownership |
| Multi-process scaling | No | Yes |
| Cross-process live SSE support | No, single-process only | Yes, when paired with Redis event bus |
| Operational simplicity | Highest | Lower |
| Dispatch recovery after process loss | Requires application-level recovery | Durable queue and processing leases |
| Best fit | Local development, tests, simple installs | Production, long-running jobs, tool-heavy runs |

#### In-memory trade-offs

Benefits:

- simplest to run
- no Redis dependency
- no separate worker runtime
- easiest local development experience
- same public API and same run engine behavior

Trade-offs:

- not durable across process crash or restart
- not suitable for multi-process worker scaling
- live event fan-out is limited to the current process
- weaker operational guarantees for long-running work

#### BullMQ trade-offs

Benefits:

- durable background dispatch
- execution is decoupled from HTTP request lifetime
- supports separate worker processes
- supports scaling total active runs by increasing worker concurrency and/or worker count
- better fit for long-running and tool-heavy runs
- supports multi-process scaling and cross-process live event delivery when used with Redis

Trade-offs:

- requires Redis
- requires running a separate `worker:runs` process
- more operational moving parts
- more deployment and monitoring complexity

### Hardening behavior

The current internal implementation adds production hardening without changing the external runs API.

#### Shared hardening

- terminal runs still no-op safely if re-executed
- `run_events` now have a unique `(runId, sequence)` ordering constraint
- final assistant result persistence is idempotent through a deterministic run result message identity

#### In-memory hardening

- local lease acquisition is still atomic within the process
- lease renewal now fails once the lease has actually expired
- release still happens in `finally`
- there is intentionally no durable restart recovery in this mode

#### BullMQ hardening

- dispatch remains idempotent around `jobId = runId`
- duplicate dispatches reuse active jobs and retry failed jobs instead of enqueueing duplicates
- the scheduling policy can migrate stale waiting work from the `interactive` queue into the `recovery` queue
- worker execution stops cooperatively if lease renewal is lost
- a worker recovery loop scans recoverable `queued` or `running` runs whose lease is missing or expired
- stale recovery re-dispatches from `run_execution_snapshots`, not from live client input
- recovery work no longer has to compete directly with fresh interactive work for the same queue capacity
- recovery aging can gradually raise the priority of older recovered jobs inside the recovery class when enabled

### Retention and maintenance

Durable runs also need ongoing cleanup for internal orchestration data and old execution history.

GAIA provides a dedicated `worker:maintenance` role that schedules maintenance tasks without moving subsystem ownership out of the bounded context that owns the data.

For runs, the cleanup policy stays in the runs application layer through `RunRetentionService`, while the maintenance worker only hosts and schedules the task.

The default retention pass prunes data in this order:

1. expired `run_processing_leases`
2. terminal `run_execution_snapshots`
3. terminal `run_events`
4. optional terminal `runs`

This ordering keeps cleanup safe and avoids deleting parent records before their dependent execution history.

### Maintenance behavior in in-memory vs BullMQ modes

Maintenance is independent from the run orchestration provider.

- In **in-memory** mode, Gaia can still run retention because persisted run rows, events, snapshots, and leases may still accumulate in the database.
- In **BullMQ** mode, Gaia uses the same retention service, but the maintenance worker typically runs alongside other worker roles and uses Redis-backed singleton locking when multiple worker replicas exist.

The default `worker:maintenance` process works in both modes. Standalone mode may run maintenance
locally without Redis. Distributed mode requires Redis locking and refuses to execute maintenance
when it cannot establish or renew singleton ownership. The lock is renewed with a token-checked
operation, and cooperative tasks receive an abort signal when ownership is lost.

### Retention config

Maintenance config lives under `maintenance`.

Example shape:

```yaml
maintenance:
   enabled: true
   runOnStartup: true
   intervalMs: 3600000
   lock:
      enabled: true
      ttlMs: 1800000
      keyPrefix: gaia:maintenance:lock
   tasks:
      runs:
         retention:
            enabled: true
            batchSize: 500
            maxBatchesPerRun: 10
            leasesMaxAgeMs: 86400000
            snapshotsMaxAgeMs: 604800000
            eventsMaxAgeMs: 2592000000
            # runsMaxAgeMs omitted by default
```

Recommended defaults:

- prune expired leases after **1 day**
- prune terminal snapshots after **7 days**
- prune terminal events after **30 days**
- keep terminal `runs` rows indefinitely unless `runsMaxAgeMs` is explicitly set

### Scheduling policy

GAIA uses a policy-driven scheduler for BullMQ-backed runs.

Right now there are two internal dispatch classes:

- `interactive` for newly created user-triggered runs
- `recovery` for stale runs redispatched from durable snapshots

This keeps the public API unchanged while improving internal scheduling behavior.

The policy is responsible for:

- choosing the dispatch class
- choosing the queue name and BullMQ prefix for that class
- choosing the effective queue priority
- exposing the worker queue configuration used at startup

This is intentionally simple, but it creates a clean seam for future scheduling evolution without rewriting the run engine or the public runs API.

### Why this avoids starvation

The primary starvation protection is reserved capacity by class.

That means:

- fresh interactive work always has dedicated worker capacity
- recovery work also has dedicated worker capacity
- a large recovery backlog cannot fully block new interactive requests
- a constant stream of new interactive requests cannot permanently starve recovery

When enabled, recovery aging provides a second layer of protection by gradually improving the effective priority of older recovered jobs.

### BullMQ scheduling config

For BullMQ-backed runs, the important config lives under `queues.registry.runs.scheduling`.

Example shape:

```yaml
queues:
   registry:
      runs:
         scheduling:
            interactive:
               queueName: run-jobs
               concurrency: 10
               priority: 1
            recovery:
               queueName: run-jobs-recovery
               concurrency: 2
               priority: 100
               aging:
                  enabled: true
                  intervalMs: 30000
                  maxBoost: 25
```

Legacy top-level settings such as `queues.registry.runs.queueName` and `queues.registry.runs.concurrency` are still honored as compatibility defaults for the `interactive` class.

#### Recommended usage

Recommended defaults:

- use **in-memory** for local development, tests, and simple single-process installs
- use **BullMQ** for durable production-style execution

If a production deployment uses in-memory mode, that is supported, but it should be understood as a simplicity-first trade-off rather than a durable background execution setup.

### Why this structure is useful

This split keeps each concern focused:

- persistence is responsible for durable state and history
- orchestration is responsible for how execution starts
- processing leases are responsible for exclusive ownership
- the run engine is responsible for the actual run logic
- the event bus is responsible for live fan-out

That is what allows Gaia to support both simple and durable execution modes without changing the external runs contract.

---

## Request/Response Decoupling

Runs are designed so execution is not tied to the lifetime of the HTTP request that created them.

That means:

- `POST /runs` returns quickly after the run is created
- the actual execution continues in the background
- clients can later poll or connect to SSE
- a temporary disconnect does not lose the run

This is the central reason all GAIA Conversation AI execution uses Runs instead of a request-bound chat call.

Bundled GAIA clients use Runs as their execution boundary. Provider and execution failures are
durable Run state and `run.failed` events, not Assistant messages. Clients may keep partial model
output visible as incomplete, but render the failure itself as a separate system status and never
send that status back in later model context. Trusted tool failures remain structured tool results
because the model may use them to correct its next tool call.

The former `POST /api/v1/chat` and `POST /api/v1/assistants/:assistantId/chat` endpoints are removed.
Clients create a durable Conversation, create a Run, and consume Run events. Provider or execution
failures become typed `run.failed` state and never become fabricated Assistant speech.

When BullMQ orchestration is enabled, that background execution usually happens in a separate run worker process rather than inside the API process.

---

## Cancellation

Runs support explicit, durable cancellation.

This is intentionally different from a client disconnecting an HTTP or SSE connection.

### What happens when a run is cancelled

When a client calls the cancel endpoint, Gaia does all of the following:

1. persists cancel intent on the `runs` row via `cancelRequestedAt`
2. emits internal cancellation signaling so the active worker or process sees it quickly
3. marks an active run as `cancelling` while shutdown is in progress
4. aborts the provider request when the underlying SDK or HTTP client supports `AbortSignal`
5. finalizes the run as `cancelled` and emits `run.cancelled`

The important design point is that the **server owns the real abort signal**.

Clients do **not** send an `AbortSignal` over HTTP. Instead, they request cancellation through the runs API, and the worker that currently owns execution creates and triggers the actual in-process `AbortController`.

### Cancel endpoint

**Endpoint:**  
`POST /runs/:runId/cancel`

**Response Example:**

```json
{
   "runId": "run_abc123",
   "status": "cancelling"
}
```

If the run has not started yet, Gaia can usually move it straight to `cancelled`.

If the run is already executing, cancellation is cooperative:

- the engine stops as soon as it reaches an abort-aware boundary
- streaming providers should stop mid-flight when their SDK or HTTP client honors abort
- tool execution and provider SDKs that do not support interruption stop at the next natural boundary instead

### Disconnect vs cancel

- disconnecting SSE stops live delivery only
- cancelling a run requests that execution itself stop

This distinction is important for durability. A browser refresh, mobile reconnect, or temporary network drop should not usually destroy useful in-flight work.

### Best-effort provider interruption

Provider cancellation is best-effort, not a hard kill.

In practice, Gaia now propagates `AbortSignal` into providers that support it through either:

- native `fetch(..., { signal })`
- OpenAI-compatible request options
- provider SDK request options where supported

Expected cancellation is treated as control flow rather than an application error.

That means:

- provider-layer aborts should log at `debug` or `info`
- chat-service cancellation should not be wrapped into a fake assistant apology
- the run engine maps the cancelled execution to `run.cancelled`
- normal error logs are reserved for real provider or orchestration failures

If a provider or tool does not support immediate interruption, Gaia still honors the durable cancel intent and prevents the run from finishing as a normal successful completion.

### Partial output behavior

Cancellation can happen after some tokens or tool results have already been produced.

That means a client may have partial output available when the final run status becomes `cancelled`.

When Gaia has enough persisted partial assistant state to materialize a durable assistant message, cancellation can also store that partial output as the run's `resultMessageId` message. That lets later conversation reloads and terminal result reads recover the stopped output from normal message storage instead of relying only on transient client memory.

For interactive clients, the recommended UX is:

- preserve partial output already received
- clearly label it as stopped or cancelled
- do not present it as a normal completed answer

---

## API Flow

### 1. Start a Run

**Endpoint:**  
`POST /runs`

Use the ID of an existing conversation, or create one with `POST /conversations` and use its returned `id`.

**Request Example:**

```json
{
  "conversationId": "abc123",
  "content": [
    { "type": "text", "text": "Summarize the last workspace run." }
  ],
  "prompt": {
    "id": "prompt_xyz",
    "variables": {
      "workspace": "my-workspace"
    }
  },
  "model": "gpt-4",
  "settings": { "temperature": 0.7 },
  "providerStreamingEnabled": true
}
```

**Response Example:**

```json
{
  "runId": "run_abc123",
  "conversationId": "abc123",
  "triggerMessageId": "msg_user_456",
  "status": "queued"
}
```

---

### 2. Cancel a Run

**Endpoint:**  
`POST /runs/:runId/cancel`

**Response Example:**

```json
{
   "runId": "run_abc123",
   "status": "cancelling"
}
```

If the run was still queued, the next poll may already show `cancelled`.

---

### 3. Polling for Status

**Endpoint:**  
`GET /runs/:runId`

**Response Example:**

```json
{
  "id": "run_abc123",
  "conversationId": "abc123",
  "status": "completed",
  "resultMessageId": "msg_asst_789",
  "updatedAt": "...",
  "completedAt": "..."
}
```

---

### 4. Fetching the Result

**Endpoint:**  
`GET /runs/:runId/result`

**Response Example:**

```json
{
  "runId": "run_abc123",
  "status": "completed",
  "message": {
    "id": "msg_asst_789",
    "role": "assistant",
    "content": [
      { "type": "text", "text": "Here is the summary..." }
    ]
  }
}
```

---

### 5. Recovering Active Run State

**Endpoint:**  
`GET /runs/:runId/recovery`

**Response Example:**

```json
{
   "runId": "run_abc123",
   "conversationId": "abc123",
   "status": "running",
   "latestSequence": 287,
   "partialMessage": {
      "messageId": null,
      "contentItems": [
         { "type": "reasoning_text", "contentItemId": "gaia_reasoning_1", "text": "Current accumulated reasoning text..." },
         { "type": "intermediate_text", "contentItemId": "gaia_intermediate_1", "text": "Checking source data..." },
         { "type": "text", "contentItemId": "gaia_text_1", "text": "The current accumulated assistant text..." }
      ]
   },
   "resultMessageId": null,
   "errorMessage": null
}
```

This endpoint is a run-centric recovery snapshot. It is intentionally separate from both the live SSE transport and the terminal `/result` read.

---

### 6. Streaming Events (SSE)

**Endpoint:**  
`GET /runs/:runId/events`  
**Accept:** `text/event-stream`

**Stream Example:**

```text
id: 1
event: run.created
data: {"runId":"run_abc123"}

id: 2
event: message.delta
data: {"contentItemId":"gaia_text_1","delta":"Hello"}

id: 3
event: message.reasoning_text.delta
data: {"contentItemId":"gaia_reasoning_1","delta":"Reasoning step..."}

id: 4
event: message.completed
data: {"message":{"id":"msg_asst_789"}}

id: 5
event: run.completed
data: {"runId":"run_abc123","resultMessageId":"msg_asst_789"}
```

---

## SSE Event Names

When streaming events from `/runs/:runId/events`, the following event names may be emitted:

| Event Name | Description |
|-----------|-------------|
| `run.created` | Run was created |
| `message.delta` | Streamed assistant text delta |
| `message.intermediate.delta` | Streamed assistant progress/intermediate text delta |
| `message.reasoning_text.delta` | Streamed reasoning delta |
| `message.reasoning_text.done` | Current reasoning segment finished |
| `message.intermediate.completed` | Assistant progress/intermediate message finished |
| `message.completed` | Assistant message finished |
| `tool_call` | Assistant invoked a tool |
| `run.cancel_requested` | Cancellation intent was durably recorded |
| `run.completed` | Run finished successfully |
| `run.cancelled` | Run was cancelled |
| `run.failed` | Run failed |
| `error` | Error occurred during execution |

**Clients should:**

- accumulate `message.delta` for streamed text
- optionally accumulate `message.intermediate.delta` for streamed progress/intermediate text
- optionally accumulate `message.reasoning_text.delta`
- treat `message.reasoning_text.done` as a reasoning-segment boundary, not a terminal event
- treat `message.intermediate.completed` as a committed progress/intermediate message boundary, not the final assistant answer
- treat `tool_call` as a committed mid-run tool invocation event
- treat `run.cancel_requested` as non-terminal and show a cancelling state if desired
- treat `run.completed`, `run.cancelled`, `run.failed`, and `error` as terminal
- fetch `/runs/:runId/result` at the end for canonical persisted output

---

## Polling vs SSE

Polling and SSE use the same underlying run execution. The difference is client behavior.

### What happens internally in both modes

In both polling and SSE modes:

1. the run is dispatched for execution by the run orchestrator
2. the run engine executes the run
3. run events are persisted to `run_events`
4. run events are published to the `RunEventBus`
5. the `runs` row is updated as the run progresses

While the run is actively being processed, Gaia also maintains a temporary processing lease so the same run is not executed concurrently by multiple owners.

So **the server still emits events even if the client is only polling**.

### Polling

Polling clients do **not** subscribe to the event bus.

Instead they:

1. call `POST /runs` with `conversationId` in the request body
2. repeatedly call `GET /runs/:runId`
3. once the run is terminal, call `GET /runs/:runId/result`

Polling reads durable state only:

- run status from `runs`
- final message from persisted data

Polling does **not** receive live token deltas.

### SSE

SSE clients do subscribe indirectly by opening:

`GET /runs/:runId/events`

That controller:

1. verifies the user can access the run
2. opens an SSE response
3. subscribes to the `RunEventBus`
4. loads persisted events after the requested sequence
5. replays missed events
6. forwards new live events as they arrive

SSE gives real-time progress and token streaming.

### Practical difference

| Feature | Polling | SSE |
|--------|---------|-----|
| Real-time token streaming | No | Yes |
| Uses `RunEventBus` live subscription | No | Yes |
| Uses persisted `run_events` | Indirectly / final state only | Yes |
| Works if client reconnects mid-run | Only by polling status again | Yes, with replay/resume |
| Simpler client | Yes | Slightly more involved |
| Better UX | No | Yes |

### When to use polling

Use polling when:

- the client does not need token-by-token output
- the environment makes SSE inconvenient
- the client only needs final completion state
- simplicity matters more than streaming UX

### When to use SSE

Use SSE when:

- the client should show output as it is generated
- you need incremental progress updates
- reconnect/replay matters
- you want the best assistant-style experience

### Best practice

For most interactive assistant clients:

- use **SSE** for live feedback
- fetch `/result` at the end for canonical persisted output

For simpler or background workflows:

- use **polling**

---

## Internal Provider Streaming vs External SSE

It is important to separate these two ideas.

### Internal provider streaming

This is how Gaia talks to the model provider.

If provider streaming is enabled, Gaia may receive partial provider output as it is generated and convert it into Gaia run events.

If provider streaming is disabled, or the provider does not support streaming, Gaia can still execute the run by making a non-streaming provider request and then emitting normalized completion events.

This behavior is controlled by:

- `providerStreamingEnabled`

### External SSE

This is how Gaia talks to the client.

The client connects to:

- `GET /runs/:runId/events`

and receives Gaia run events over Server-Sent Events.

### Why this distinction matters

These are independent concerns:

- a run can use provider streaming internally and still be consumed by polling only
- a run can avoid provider streaming internally and still be exposed over SSE externally
- SSE is the client transport
- provider streaming is the provider execution mode

Client SSE delivery and provider streaming are independent settings.

### Fallback behavior

If provider streaming is unavailable, Gaia should still:

- perform a non-streaming provider call
- emit a normalized `message.completed` event so the external run contract remains consistent
- complete the run normally
- persist the final assistant message
- emit terminal run events
- make the final result available through `GET /runs/:runId/result`

---

## Run Event Persistence vs Event Bus

It is important to distinguish these two layers.

### Persisted events (`run_events` table)

These are:

- durable
- replayable
- queryable later
- the source of reconnect replay

### Event bus

The `RunEventBus` is for **live fan-out** only.

It is used to push events to currently connected live consumers, such as SSE connections.

The event bus does **not** replace the database event log. Its job is only to move newly created events to active listeners.

### Why both exist

If the system only used an event bus:

- disconnected clients would miss events
- reconnect would be fragile

If the system only used persistence:

- there would be no efficient live streaming

So Gaia uses both:

- persistence for durability and replay
- event bus for live delivery

### How the event bus works in-memory

In-memory event bus delivery is local to a single backend process.

In this mode:

- listeners are stored in memory
- the publisher delivers events directly to local subscribers
- SSE works only when the subscriber is connected to the same process that published the event

This works well for:

- local development
- single-instance deployments
- in-memory orchestration

It does **not** support live fan-out across multiple backend instances.

### How the event bus works with Redis

Redis-backed event bus delivery is used for cross-process and cross-instance live fan-out.

In this mode:

- events are still persisted in the database first
- the publisher also publishes the live event to a Redis Pub/Sub channel for that run
- API processes with active SSE subscribers receive the live event from Redis and forward it to connected clients

This allows:

- a worker process to execute the run
- a different API process to host the SSE connection
- the client to still receive live events correctly

This is why the Redis-backed event bus is important when BullMQ orchestration is enabled.

### Relationship between orchestration and the event bus

The run orchestrator and the run event bus solve different problems:

- `RunOrchestrator` decides where and how execution starts
- `RunEventBus` delivers live events from active execution to active listeners

The processing lease service solves a third problem:

- `RunProcessingLeaseService` decides who currently owns the right to process the run

The persistence layer solves a fourth problem:

- `Run` and `RunEvent` storage remain the durable source of truth

For example:

- in-memory orchestration often pairs naturally with the in-memory event bus in simple deployments
- BullMQ orchestration commonly pairs with the Redis event bus so worker-produced events can reach API-hosted SSE subscribers

---

## Reconnect and Resume Behavior

The SSE endpoint supports reconnect and replay.

For browser, mobile, and desktop clients that need to recover after refresh, sleep, or process restart, the recommended recovery shape is run-centric:

1. call `GET /runs/:runId/recovery`
2. render the returned partial assistant state immediately
3. if the run is still active, reconnect SSE with `?after=<latestSequence>`
4. if SSE reconnect is unavailable or fails repeatedly, fall back to polling `GET /runs/:runId`
5. fetch `GET /runs/:runId/result` when the run reaches a terminal state

### Resume sources

The server can resume from either:

- `?after=<sequence>`
- `Last-Event-ID` header

If both are present, query parameter `after` takes precedence.

### Why this matters

If a client disconnects and reconnects while a run is still active, it can:

1. reconnect with the last seen event sequence
2. replay missed persisted events
3. continue receiving live events

### Standard SSE behavior

Browser `EventSource` clients usually reconnect automatically and send:

`Last-Event-ID`

Because the server emits:

```text
id: <sequence>
```

this works naturally with standard SSE reconnect behavior.

### Reconnect flow

1. client receives events with SSE `id`
2. connection drops
3. client reconnects
4. server replays persisted events after the last seen sequence
5. server resumes live streaming

---

## Disconnect Behavior

Disconnecting an SSE client does **not** cancel the run by default.

That means:

- the SSE listener is removed
- the run may continue in the background
- the final result remains available later
- the client can reconnect and replay missed events

This is the preferred behavior for durable assistant-style systems.

### Why this is useful

It protects against:

- browser refreshes
- app restarts
- mobile network drops
- temporary client failures

### When explicit cancellation should happen

If the user wants the run to stop, the client should call a cancel action explicitly.

Disconnect alone should generally mean:

- stop live delivery
- not stop run execution

### Browser refresh and wake behavior

For browser-based chat UIs, a refresh or temporary device sleep should usually be treated the same way as any other disconnect:

- keep the run alive on the server
- restore conversation messages from durable storage
- restore a conversation-scoped “assistant is still working” indicator if the run is still non-terminal
- call `GET /runs/:runId/recovery` on page load, focus, or resume to hydrate the latest partial assistant state
- if the run remains active, optionally continue SSE from `after=latestSequence`
- fall back to polling `GET /runs/:runId` when SSE continuation is unavailable or repeatedly fails
- fetch `GET /runs/:runId/result` once the run reaches `completed`

After a browser disconnect, the Run remains authoritative. Recover its existing state rather than create another Run.

## Recovery Architecture

The recovery feature is a run-centric reconnect and resume mechanism for durable assistant execution.

The public contract is intentionally split by responsibility:

- `GET /runs/:runId/recovery` returns the latest recoverable run state
- `GET /runs/:runId/events?after=<sequence>` continues live delivery after the recovered point
- `GET /runs/:runId/result` returns the canonical terminal assistant result

This is run-centric rather than conversation-centric because the durable execution boundary in Gaia is the run.

### What Recovery Adds

Recovery exists so clients can:

- restore partial assistant text after refresh, reconnect, sleep, or temporary disconnect
- continue streaming from the last durable event sequence instead of restarting the run
- read the final assistant message from canonical durable storage once the run is terminal

This keeps the client model clean:

- `/recovery` hydrates current recoverable state
- `/events?after=...` resumes live continuation
- `/result` reads the final canonical output

### Durable Data Model

Recovery uses two persistence layers with different responsibilities:

- `run_events` remain the authoritative durable history
- `run_recovery_projections` is a rebuildable, non-authoritative read model for fast recovery reads

The projection table is keyed by `runId` and stores a compact recovery view, including:

- `latestSequence`
- `status`
- `statusDetail`
- `partialMessageId`
- `partialContentItems`
- `resultMessageId`
- `errorMessage`
- `terminalAt`

The projection is intentionally not the source of truth. If it is missing, stale, or inconsistent, Gaia rebuilds recovery state from `run_events`.

### Write Flow

When a run event is produced, Gaia follows one of two orders depending on the event type.

For speculative delta events:

1. publish the event live immediately
2. mirror it into the live buffer used for reconnect overlay
3. append it durably to `run_events` in the background
4. let the recovery projection catch up asynchronously when applicable

For committed message and run lifecycle events:

1. flush pending speculative-delta appends
2. persist the current event to `run_events`
3. enqueue the projection update in sequence order
4. publish the event to the live run event bus

This is why committed boundaries stay fast without becoming speculative:

- Gaia waits for durable truth
- Gaia does not wait for projection freshness

Projection updates are sequence-guarded:

- duplicate or out-of-order updates are ignored
- gaps prevent projection advancement
- replay remains the correctness backstop

That ordering is important. Live fan-out is never treated as the durable source of truth, and the projection is never trusted ahead of persisted events. The live buffer exists only to bridge the gap between immediate publication and durable append during active runs.

When Redis is enabled, Gaia mirrors that live buffer into Redis so reconnects can bridge short speculative tails across instances. In in-memory mode, the same logic still works inside a single process, but speculative live-tail continuity is only same-process. Durable replay from `run_events` remains authoritative in both modes.

### What The Projection Is Still For

Recovery correctness is not projection-based, but projections are still important.

The projection exists to provide a fast, compact read model for the latest recoverable run state without replaying the full `run_events` history every time.

That means the projection is still used for:

- fast `GET /runs/:runId/recovery` reads when the projection is fresh
- reducing replay work and database load for active and recently completed runs
- storing compact partial-message state such as latest text, reasoning text, terminal status, and `resultMessageId`

The projection is not used for:

- authoritative replay correctness
- proving that a committed boundary is durable
- determining truth when it disagrees with `run_events`

So the projection remains a rebuildable acceleration structure, not the source of truth.

### Recovery Read Flow

When `GET /runs/:runId/recovery` is called, Gaia:

1. loads the run row
2. loads the projection row for the run, if one exists
3. checks whether the projection is still fresh

A projection is considered fresh only if:

- there are no later durable events after `projection.latestSequence`
- the projection still matches the current `runs` row for state that can change outside a new content event, such as `status`, `statusDetail`, `resultMessageId`, and `errorMessage`

If the projection is fresh, Gaia returns it immediately.

If the projection is missing, behind, or stale, Gaia rebuilds the recovery snapshot from `run_events` and may refresh the projection from that rebuilt snapshot.

If replay fails, Gaia returns a minimal safe snapshot from the current run row rather than trusting stale projection state.

### Why The Projection Is A Database Table

For this feature, a database table is the correct storage choice, not a Redis cache.

The projection should survive:

- API process restarts
- worker restarts
- machine restarts
- reconnects that happen after a longer delay

A Redis cache is useful for transport, fan-out, locks, and short-lived coordination, but it is not the right primary store for recovery state because:

- it is operationally treated as cache-like infrastructure in many deployments
- eviction, TTLs, or topology changes can remove state unexpectedly
- it is not the canonical durability layer for runs in Gaia
- recovery needs to stay aligned with the same durable database truth as `runs` and `run_events`

So the enterprise pattern here is:

- database-backed projection table for durable fast reads
- `run_events` as source of truth
- replay fallback for correctness
- Redis only for live delivery or coordination concerns, not as the recovery state authority

### Retention And Cleanup

`run_recovery_projections` is optimized for active and recently terminal runs, not permanent archival.

Old terminal projection rows are pruned by the existing run retention maintenance pass. This is safe because:

- the projection is rebuildable and non-authoritative
- `run_events` remain available under normal retention policy
- recovery state can still be rebuilt from durable history when needed

### Client Guidance

Recovery is primarily for clients that need reconnect and resume behavior across session interruptions, such as browser, mobile, or desktop app surfaces.

The recommended client flow is:

1. create or continue a run
2. if the client reconnects, call `GET /runs/:runId/recovery`
3. render the returned partial assistant state immediately
4. if the run is still active, reconnect SSE with `after=latestSequence`
5. when terminal, fetch `GET /runs/:runId/result`

The current bots repository does not need to implement this recovery flow right now. Its current usage pattern is still valid because it either:

- polls runs to a terminal state, or
- starts a fresh SSE stream and consumes it live

Clients can adopt recovery snapshots independently. Bots may continue using their existing durable event-replay path.

---

## Current Event Bus Architecture

Gaia supports two `RunEventBus` implementations.

### 1. In-memory event bus

Used for:

- local development
- single-instance deployments
- simple environments

Characteristics:

- very simple
- fast
- only works inside one backend process
- cannot fan out live events across multiple backend instances

If the app is scaled horizontally, an in-memory bus is not enough.

### 2. Redis event bus

Used for:

- multi-instance deployments
- horizontally scaled backends
- production live event fan-out

Characteristics:

- uses Redis Pub/Sub
- allows any backend instance to publish live run events
- allows another backend instance holding the SSE client to receive them
- works well with DB-backed replay

This is also the natural pairing for BullMQ-based durable run execution, because the run worker and the SSE endpoint may live in different processes.

### Why Redis Pub/Sub was chosen

For Gaia, Redis Pub/Sub is the right fit because:

- `run_events` already provides durability
- Redis only needs to handle live cross-instance fan-out
- it is simpler than Redis Streams for this use case

### Why not Redis Streams here

Redis Streams are better when Redis is also the durable event log.

In Gaia, the durable event log is already the database, so Streams would add unnecessary complexity.

---

## Current Orchestration Architecture

Gaia supports two run orchestration implementations.

### 1. In-memory run orchestrator

Used for:

- local development
- simple deployments
- tests

Characteristics:

- dispatches directly to the run engine in the same process
- does not require a separate worker process
- is simple to reason about
- is not durable across process failure
- uses an in-memory processing lease to avoid duplicate local execution

### 2. BullMQ run orchestrator

Used for:

- durable background execution
- production-style deployments
- long-running assistant jobs

Characteristics:

- enqueues a BullMQ job for the run
- requires Redis and a run worker process
- keeps execution independent from the API request lifecycle
- allows the API process and worker process to scale separately
- uses a durable processing lease so only one worker owns active processing for a run at a time

### Worker process role

When BullMQ orchestration is enabled, Gaia usually runs a separate `worker:runs` process.

For retention and other future scheduled cleanup, Gaia can also run a separate `worker:maintenance` process.

Gaia can also run a combined in-process worker host through `workers` for local development or simple single-host deployments. That combined host reuses the same backend IoC container and starts multiple worker roles inside one Node.js process, including maintenance, while the standalone `worker:runs` and `worker:maintenance` entrypoints remain the preferred production deployment shapes when those roles need to be operated independently.


### `run_execution_snapshots` Table

| Column    | Type       | Description |
|-----------|------------|-------------|
| runId     | uuid       | Primary key and foreign key to `runs.id` |
| payload   | json/jsonb | Immutable serialized `StartRunInput` snapshot used for safe redispatch |
| createdAt | timestamp  | Creation time |
| updatedAt | timestamp  | Last update time |

`run_execution_snapshots` stores the immutable execution input for a run.

It exists so durable recovery can re-dispatch the exact internal run request without changing the public API.
That process:

3. Server stores an immutable execution snapshot for recovery
4. Server emits and persists `run.created`
5. The run orchestrator dispatches execution
6. Processing ownership is acquired through the processing lease service
7. The run engine starts processing
8. Engine emits events such as:
This is a normal background-job architecture pattern.

### Boundary summary

The internal boundaries are:

9. Each event is:
- `RunOrchestrator` dispatches execution
- `RunProcessingLeaseService` protects exclusive processing ownership
10. Clients either:
- `RunEventBus` delivers live events to active listeners
- `RunRepository` and `RunEventRepository` remain the durable source of truth
11. When processing finishes, the processing lease is released
These boundaries are the same in both in-memory and BullMQ modes.

- persist the immutable execution snapshot used for durable redispatch
### Processing lease behavior

- stop execution cooperatively if lease renewal is lost
Used when runs execute in the same backend process.

- make terminal result persistence idempotent
- disappears when the process exits
2. persist an immutable run execution snapshot
3. persist and publish `run.created`
4. dispatch execution through `RunOrchestrator`
5. acquire processing ownership through `RunProcessingLeaseService`
6. execute the run through `RunEngine`
7. persist and publish run events as execution progresses
8. persist the final result and terminal run status
9. release processing ownership
- stored in the database in `run_processing_leases`
- a recovery loop can safely re-dispatch queued or expired runs using the stored execution snapshot

This keeps ownership tracking separate from the user-facing `Run` record while still supporting reliable background processing.

### Hardening behavior

The current implementation now hardens both modes without changing the external runs API.

#### Shared hardening

- `RunOrchestrator` dispatch remains internal; external endpoints are unchanged
- `RunEngine` no-ops on terminal runs
- `run_events` now enforce unique ordering per run through a unique `(runId, sequence)` constraint
- final assistant result persistence is idempotent through a deterministic result message identity

#### In-memory mode hardening

- local lease acquisition remains atomic within the process
- lease renewal now fails once a lease has actually expired
- release still happens in `finally`
- no durable restart recovery is attempted by design

#### BullMQ mode hardening

- BullMQ dispatch is idempotent around `jobId = runId`
- duplicate dispatches reuse active jobs and retry failed jobs instead of enqueueing duplicates
- worker execution cooperatively stops if lease renewal is lost
- a worker recovery loop scans for recoverable `queued` and `running` runs whose lease is missing or expired
- recovery re-dispatches from `run_execution_snapshots`, not from client input

### Client impact

From the client side, the runs contract stays the same:

- create a run
- poll or stream events
- fetch the final result

The main difference is internal:

- in-memory mode executes the run in the API process
- BullMQ mode dispatches execution to a worker process

### Future extensibility

Because orchestration is behind `RunOrchestrator`, Gaia can add other execution backends later, such as Temporal, without changing the public runs API.

The same applies to processing ownership. Gaia can preserve the same runs contract while changing how ownership and recovery are implemented internally.

---

## Sequence Generation

Run events must have monotonic per-run sequence numbers.

### In-memory sequence generator

Works for:

- single-instance only

Does not work reliably across multiple backend instances.

### Redis sequence generator

For multi-instance deployments, Gaia uses Redis-backed sequence generation so that:

- event sequence numbers remain monotonic
- all backend instances share the same counter for a run
- each event consumes exactly one atomic `INCR`, so pod termination cannot strand a reserved block
- active Run counters remain unexpired and are expired only after terminal cleanup

This is important for correct replay and ordering.

---

## Multi-Instance Production Setup

For horizontally scaled production, the recommended setup is:

- **Database** for durable run and event persistence
- **Redis Pub/Sub** for live cross-instance event fan-out
- **Redis-backed sequence generator** for shared per-run ordering

### Result

This gives:

- durable replay
- reliable SSE reconnects
- live streaming across multiple backend instances
- correct event ordering

---

## Example Client Flows

### Polling Command

1. Start run  
   `POST /runs`
2. Poll status  
   `GET /runs/:runId`
3. When terminal, fetch result  
   `GET /runs/:runId/result`

### SSE Command

1. Start run  
   `POST /runs`
2. Open event stream  
   `GET /runs/:runId/events`
3. Accumulate streamed deltas
4. On terminal event, fetch canonical result  
   `GET /runs/:runId/result`

### SSE Reconnect Flow

1. Connect to `/runs/:runId/events`
2. Receive SSE events with `id`
3. Store last seen sequence
4. If disconnected, reconnect with:
   - `?after=<lastSequence>`, or
   - automatic `Last-Event-ID`
5. Replay missed events
6. Continue live streaming

---

## The `statusDetail` Field

The `statusDetail` field is optional and is used only when the current `status` needs extra temporary explanation.

- `queued_backpressure`
- `cancelling`

It is intentionally sparse and is not required for runs to function.

---

## Chat Context Preparation

Conversation AI executes through `/runs`, which owns the shared context preparation rules:

- model resolution
- prompt/instruction resolution
- settings mapping
- message history building
- token/context trimming

Provider-specific APIs may still use chat terminology internally, but they receive the same immutable
Run execution snapshot rather than a separate GAIA `/chat` request path.

---

## Design Rationale

Gaia runs are designed around these principles:

- **Durability**: execution history and final outputs are persisted
- **Replayability**: reconnecting clients can catch up
- **Observability**: events make execution visible
- **Asynchrony**: runs continue independently of the client connection
- **Streaming UX**: SSE gives real-time feedback
- **Scalability**: Redis enables live fan-out across multiple backend instances

---

## Troubleshooting

### `listenerCount: 0`

This means there is no active local SSE subscriber for that run at that moment.

Possible reasons:

- no client is connected to `/runs/:runId/events`
- the client disconnected
- the event was published after SSE cleanup

This does **not** necessarily mean the run is broken.

### Run still emitting events after client disconnect

This is normal.

It means:

- the run engine is still executing
- the live SSE client disconnected
- the run continues in the background

### Redis Pub/Sub appears empty in Redis Insight

This is usually because:

- Pub/Sub messages are ephemeral
- you must subscribe before messages are published
- you must subscribe to the exact channel or matching pattern

Example channel format:

```text
gaia:runs:events:<runId>
```

### Reconnect replays too much history

This usually means the client reconnected without:

- `?after=<lastSequence>`, or
- `Last-Event-ID`

### Live SSE works locally but not across multiple instances

This usually means the app is still using:

- `InMemoryRunEventBus`

instead of Redis-backed implementations.

---

## Workspace Artifacts In Runs

Workspace Runs are ephemeral execution environments, but explicitly published deliverables are
durable. A Workspace created by a native AI Run stores that Run as `parentRunId`. Successful
`workspace_artifacts_publish` calls append typed artifact metadata to the Workspace output and
transactionally create Media references. Before the final `message.completed` event, the native Run
engine appends canonical `{ type: "file", mediaId }` items to the Assistant Message.

Recovery reads the persisted Message and Workspace output; it never reconstructs a signed URL or
reopens the deleted sandbox. If model execution fails after publication, the artifact remains
recoverable from the Workspace output, tool result, and Library. See
[Workspace Execution](./workflow-runs.md) for publication policy and [Object Storage](./storage.md)
for durable delivery.

---

## See Also

- Chat Context Preparation
- Events and Streaming
- Durable Workflows
- Redis Infrastructure
