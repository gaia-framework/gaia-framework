---
sidebar_position: 2
---

# Scheduled Tasks Architecture

Scheduled task definitions and occurrences are persisted before execution. The scheduler dispatches work through the same conversation, delivery and Run services used by interactive requests.

## Design Goals

Scheduled tasks follow these constraints:

- scheduled reminders must survive process restarts
- execution must be safe across multiple workers
- one-off and recurring schedules must both be supported
- task-triggered messages must flow through the same conversation model as normal assistant output
- task-triggered runs must flow through the same run engine and lifecycle model as interactive runs
- browser websocket delivery must preserve the existing mediator envelope
- bot delivery must be acknowledged by the platform adapter before an attempt becomes sent
- the system must work whether runs are executed in memory or through BullMQ/Redis

## Core Building Blocks

### 1. Task definition

A task definition is the durable source of truth for a scheduled job. It stores:

- the owning user
- schedule metadata
- routing metadata
- delivery channels
- payload details
- lifecycle state such as active, paused, or cancelled

A task can execute in one of two modes:

- `message` — create and deliver an assistant-style message payload
- `run` — create a real run and let the normal run pipeline execute it

### 2. Execution records

Each due occurrence creates a scheduled task execution record. That record captures:

- which task occurrence fired
- lease and processing state
- success or failure outcome
- any generated message or run linkage
- retry-safe bookkeeping

This gives the scheduler an idempotent execution boundary.

### 3. Delivery attempts

Delivery attempts are tracked separately so the system can distinguish between:

- generating the task output
- persisting it
- pushing it live over websocket
- delivering it through email

## Why `cron-parser` is only a helper

Recurring schedules use `cron-parser`, but only for **validation and next-occurrence calculation**.

It is **not** the scheduler.

The runtime scheduler is now a **hybrid wakeup + reconciliation system**:

1. task CRUD and post-execution state changes register the next wakeup immediately
2. a wakeup host fires close to `nextTriggerAt`
3. the worker still polls on an interval as a reconciliation sweep
4. due work is still claimed atomically with leases
5. execution records are still the durable occurrence boundary

That keeps scheduling aligned with the rest of the backend worker architecture while reducing avoidable timing lag.

## Runtime Modes

Scheduled tasks use the same runtime profiles as Runs.

### In-memory mode

When Redis is disabled, or when `queues.defaultProvider` is not `bullmq`, the backend starts the scheduler host **inside the main backend process**.

Config that drives this mode:

- `scheduledTasks.enabled = true`
- `cache.redis.enabled = false`, or `queues.defaultProvider != bullmq`
- `scheduledTasks.pollIntervalMs` controls the reconciliation poll interval

That means simple deployments only need the normal API/backend process:

- no dedicated scheduler worker process
- no BullMQ dependency for scheduled task wakeups
- in-memory timers wake the scheduler close to `nextTriggerAt`
- interval polling remains as reconciliation and restart recovery
- scheduled `message` tasks run directly after inline polling claims them
- scheduled `run` tasks dispatch into the existing in-memory run orchestrator

This keeps local and simple installs aligned with the existing in-memory run behavior.

### BullMQ / durable worker mode

When Redis is enabled **and** `queues.defaultProvider = bullmq`, the main backend process does **not** host the scheduler host.

Config that drives this mode:

- `scheduledTasks.enabled = true`
- `cache.redis.enabled = true`
- `queues.defaultProvider = bullmq`
- `scheduledTasks.pollIntervalMs` still controls reconciliation polling inside the scheduler worker

In that mode you run the dedicated scheduler worker process, which consumes delayed BullMQ wakeup jobs, still performs reconciliation polling, and hands scheduled runs into the durable worker topology.

So the runtime swap is:

- **memory / non-BullMQ** → inline scheduler in the backend process
- **Redis + BullMQ** → dedicated scheduler worker host

## Adapter Selection vs Host Placement

GAIA uses two related but different runtime decisions.

### 1. Adapter selection

This decides which implementation backs a dependency.

Examples:

- in-memory vs Redis conversation context cache
- in-memory vs Redis run event bus
- in-memory vs BullMQ run orchestrator

This is usually driven by config like Redis enablement and queue provider selection.

### 2. Host placement

This decides where a long-running loop lives.

Examples:

- scheduler host inline in the API process
- scheduler host in a dedicated worker process
- maintenance host inline in the API process
- maintenance host in a dedicated worker process

These are not the same choice.

- adapter selection answers: which concrete class should be bound?
- host placement answers: should the API process run this loop, or should a separate worker process run it?

Scheduler and maintenance do not make this decision the same way.

- scheduler derives host placement from BullMQ durability
- maintenance uses explicit configuration with `maintenance.hostMode`

The key config knobs are:

- scheduler enablement: `scheduledTasks.enabled`
- scheduler placement signal: `cache.redis.enabled` plus `queues.defaultProvider`
- scheduler polling cadence: `scheduledTasks.pollIntervalMs`
- maintenance enablement: `maintenance.enabled`
- maintenance placement: `maintenance.hostMode = inline | dedicated-worker`
- maintenance cadence: `maintenance.intervalMs`
- maintenance cross-process locking: `maintenance.lock.enabled`

Standalone mode may omit Redis locking and run maintenance locally. Distributed mode requires the
lock, renews it at one third of its TTL, and fails closed if Redis cannot confirm ownership.
Framework maintenance tasks receive an abort signal and check it between bounded batches.

That is why the backend bootstrap can always attempt to start the inline host safely.

- if the effective mode is `inline`, the host starts and returns a worker handle
- if the effective mode is `dedicated-worker`, the inline starter exits early and returns `null`

So calling an inline starter from the API bootstrap does **not** mean the inline loop always runs.

It means the host starter performs the runtime decision internally and only starts when the effective mode says it should.

There is still an important difference between scheduler and maintenance.

- the scheduler participates in the durable worker topology and uses BullMQ-backed wakeup behavior when BullMQ mode is enabled
- maintenance does not enqueue maintenance jobs into BullMQ and does not consume a BullMQ queue
- maintenance remains an interval-driven loop that runs tasks directly in process

So for maintenance, host placement is an explicit operator choice rather than something inferred from BullMQ durability.

## End-to-End Execution Flow

## Step 1: Task creation

Tasks are created through the scheduled task application service, which validates:

- ownership
- schedule shape
- timezone
- routing options
- payload shape
- supported delivery channels

The definition is then persisted with its next due timestamp.

For assistant-driven task creation, the tool layer does **not** supply raw conversation identifiers. The current `conversationId` is already injected by the runtime, so application-layer business logic decides how to use that context.

The current rules are:

- one-time `message` reminders default to `reply_to_origin` when they are created from an active conversation
- recurring tasks default to `dedicated_conversation`
- `run` tasks default to `dedicated_conversation`
- callers may express a high-level routing preference, but the system owns the actual stored origin and target conversation ids

For one-time schedules, the server now prefers **schedule intent** over AI-computed absolute timestamps.

The supported one-time inputs are:

- `relative` — for requests like “in 3 minutes”, “in 2 hours”, or “in 5 days”
- `localDateTime` + `timezone` — for requests like “tomorrow at 9am New York time”
- `dueAt` — only when the caller already has an exact future ISO-8601 instant

This matters because the model should not be trusted to invent authoritative timestamps from vague natural language. Relative delays are resolved on the server using current server time, and local date/time requests are resolved on the server using the supplied IANA timezone.

When `dueAt` is used, it is treated as an absolute instant. That means a value like `2026-03-25T07:17:00.000Z` is already UTC and will **not** be shifted by `timezone`. The timezone field remains relevant for recurring schedules and for `localDateTime`, but it does not reinterpret an already-zoned one-time timestamp.

To avoid accidental immediate execution caused by bad tool-generated timestamps, materially past one-time `dueAt` values are rejected during validation instead of being accepted for immediate processing.

## Step 2: Scheduler polling

The active scheduler host loads active tasks on startup and registers a wakeup for each active definition.

When a task is created, updated, resumed, or advanced after an occurrence, the next wakeup is re-armed immediately.

The worker still continuously polls for due tasks on an interval.

For each eligible task it:

- checks task state
- atomically acquires a lease
- creates or resumes an execution record
- advances the task's next due timestamp for recurring schedules

This is what makes the system safe when more than one scheduler instance is running.

Wakeups optimize *when* the worker checks. Polling and leases still protect correctness.

## Step 3: Route by execution mode

## Conversation Activity And Unread Behavior

Scheduled tasks integrate with the same conversation activity and unread model as interactive chat.

The important Phase 1 rules are:

- scheduled task output updates `conversations.lastActivityAt`
- scheduled task output may produce unread for the owning user
- scheduled execution does not automatically advance `conversation_participant_state`

The resulting behavior is:

- tasks create durable visible activity
- tasks do not simulate a read event

That applies to both execution modes:

- `message` mode persists visible output and can create unread
- `run` mode persists trigger and result messages through the normal run flow and can create unread

For first-party clients, scheduled-task-originated conversation changes now also flow through the account-scoped user-event channel on `/session`.

That channel is distinct from run-specific streaming and other realtime paths:

- `/session` is the primary first-party transport for account-scoped conversation-summary freshness and notification lifecycle events
- run-specific live execution updates still use the run event stream
- clients still reconcile through normal HTTP conversation reads after receiving an event or after reconnecting

This keeps scheduled task delivery transport-agnostic internally while giving first-party clients a clean account-level realtime hook.

This keeps automation behavior aligned with the rest of the conversation model.

Once a task is claimed, the processor branches by payload kind.

### `message` mode

The processor:

1. resolves the destination conversation
2. persists the assistant message through the normal conversation path
3. triggers configured delivery channels

### `run` mode

The processor:

1. creates a scheduled-origin run
2. stamps the run with task metadata
3. hands the run to the existing run orchestration pipeline
4. lets the run engine produce normal run events and final state

### Conversation activity classification

Scheduled tasks also participate in the shared conversation activity model.

That means scheduled outputs do not only persist conversation messages; they also update conversation recency metadata used for sidebar ordering and future notification policy.

The important rule is:

- scheduled-origin visible conversation activity is classified as `scheduled_task_message`

That applies to:

- scheduled `message` mode outputs persisted directly into a conversation
- scheduled `run` trigger messages persisted before the run is dispatched
- scheduled `run` result messages persisted when the run finishes

This is intentional even when the stored message role is `user` or `assistant`.

The role answers “how should this message participate in chat history and model context?”

The activity classification answers “what kind of thread activity happened for ordering and notification policy?”

For scheduled automation, the latter answer should remain automation-aware.

## Conversation Routing

Scheduled tasks do not invent a parallel messaging model.

Instead, routing is handled by a dedicated conversation routing service with two policies:

- `reply_to_origin` — reuse the conversation context that created the task
- `dedicated_conversation` — create or reuse a task-specific conversation for ongoing scheduled updates

This split is intentional:

- the assistant can express intent like “send this back here” or “keep this in a separate task thread”
- business logic decides the concrete conversation identifiers
- the scheduler persists those identifiers only after ownership and routing rules are applied

When a dedicated conversation is created from a bot source, GAIA preserves both the external
`sourceConversationId` and the internal Bot Service binding. The binding is derived from the
delegated bot session and is never accepted from a public Conversation request. A deleted Bot
Service leaves its former Conversations detached; they are not silently reassigned to another
service. Legacy unbound Conversations may be claimed once only when exactly one eligible receiver
exists for the platform.

## Delivery Channels

The system supports three delivery channels.

### Conversation delivery

This is the canonical channel.

The task result is persisted as a conversation message so history, retrieval, and later UI loads all see the same durable state.

### Websocket live delivery

Browser delivery continues through the websocket mediator and uses the existing
`message.completed` envelope. Discord, Slack, and Telegram use a separate acknowledged routed
invocation:

```text
TaskDeliveryAttempt = sending
  -> bound <Bot Service>:<platform> receiver
  -> scheduled_delivery.deliver
  -> platform API result
  -> delivered | retryable not_sent | failed | outcome_unknown
```

Each scheduler try receives a routed invocation ID derived from the durable delivery-attempt ID and
its monotonic attempt count. The stable delivery-attempt ID is carried separately as
`payload.deliveryId`, and the bot uses it to deduplicate platform sends. This separation permits a
confirmed pre-send `not_sent` result to retry without replaying a cached routed failure, while one
scheduler try and all delivered, permanent, or uncertain outcomes stay deduplicated. In distributed
mode, Redis owns the authoritative receiver generation and durable invocation metadata prevents API
fanout from dispatching one routing attempt twice. If the platform may have accepted a message but
the acknowledgement is lost, GAIA records `outcome_unknown` and does not retry automatically.

The Bot Service key is accepted only on `/bot`, only in the `Authorization` header, and only with
`bot:receive-deliveries`. User bearer tokens, full personal or Admin keys, unrelated scoped keys,
and query-string credentials are rejected. Scheduled bot delivery is text-only in this version.

### Email delivery

If enabled, the task output is also routed through the existing user/email access path so email remains a secondary projection of the same scheduled occurrence.

## How Scheduled Tasks Integrate With Runs

Scheduled executions use the normal Run lifecycle, including persistence, events and recovery.

A scheduled task in `run` mode does not implement a second execution engine. It uses the existing run system.

### Run metadata

Runs now carry scheduled-task metadata such as:

- `origin = schedule`
- `taskDefinitionId`
- `taskExecutionId`

That makes it possible to connect run lifecycle events back to the triggering scheduled occurrence.

### Run dispatch

The scheduled run dispatch service creates a run in the same way the rest of the backend expects, then hands control to the configured runtime path:

- in-memory execution when the backend is running locally or without queue-backed workers
- BullMQ/Redis-backed processing when queued workers are enabled

Because dispatch reuses the established run orchestration path, scheduled tasks work in both runtime modes without needing a separate run implementation.

### Run completion tracking

`NativeRunEngine` now finalizes scheduled-origin runs back into the scheduled task lifecycle service.

That means when a scheduled run:

- completes
- fails
- is cancelled

…the matching scheduled execution record is updated consistently.

## In-App Notifications

Scheduled task lifecycle events create durable notifications for user-visible outcomes.

When a scheduled-origin run finishes, the lifecycle service may create an in-app notification for the owning user:

- `scheduled_task.completed`
- `scheduled_task.failed`
- `scheduled_task.cancelled`

Those notifications are separate from conversation persistence.

- conversation activity still updates recency and unread state through the normal summary projection path
- notification rows give the user a durable account-level record that a background task succeeded, failed, or was cancelled
- when a dedicated or origin conversation exists, the notification may include an action back into that conversation

This is intentionally best-effort.

Scheduled task completion should not fail just because notification creation or notification fanout has a transient problem.

## Worker Topology

There are two runtime shapes depending on deployment mode.

### In-memory shape

In simple deployments, the API process is responsible for:

- task CRUD endpoints
- tool-driven task management
- normal user traffic
- inline scheduled task wakeups
- reconciliation polling
- in-memory scheduled run dispatch

### Durable worker shape

In BullMQ mode, the API process is responsible for:

Responsible for:

- task CRUD endpoints
- tool-driven task management
- normal user traffic

### Scheduler worker

In BullMQ mode, the dedicated scheduler worker is responsible for:

- consuming delayed scheduled-task wakeup jobs
- polling due tasks
- claiming leases
- creating execution records
- invoking message-mode processing or run dispatch

### Maintenance worker

Responsible for retention and cleanup, including scheduled task execution history and delivery-attempt pruning based on config.

## Reliability Model

Persistence, execution and delivery have separate failure and recovery behavior:

### Durable definitions

Schedules are stored in the database, so task intent survives restarts.

### Wakeup rehydration

On startup, the active scheduler host rehydrates active tasks and re-registers their next wakeups from the database.

### Lease-based claiming

Workers claim due tasks with leases so the same occurrence is not processed concurrently under normal operation.
The active worker renews its lease at one-third of the configured duration and propagates an
`AbortSignal` into processing. Confirmed lease loss stops additional effects. Scheduler shutdown
stops polling, aborts the active cycle, and drains it within the host's bounded grace period.

### Execution-level bookkeeping

Each occurrence gets its own durable execution record, which makes retries and auditing possible.

### Delivery separation

Persistence and delivery are tracked separately, which prevents websocket or email issues from corrupting the canonical scheduled execution state.
Each channel has a durable delivery claim, attempt count, retry time, and sanitized error category.
Conversation persistence and acknowledged WebSocket delivery can be retried safely. If an email
provider may have accepted a message but its acknowledgement is lost, GAIA records
`outcome_unknown` and requires an explicit retry decision rather than risking duplicate mail.

## API and Tooling Surface

Scheduled tasks are manageable through both HTTP endpoints and the AI tool layer.

The management surface covers:

- create
- update
- list
- fetch single task
- pause
- resume
- cancel
- delete
- list executions
- fetch a specific execution

This keeps assistant-driven scheduling and direct API usage aligned.

## Configuration

Scheduled task behavior is controlled through validated backend configuration, including:

- scheduler polling interval
- wakeup rehydration batch size
- optional BullMQ wakeup queue settings for queue name, prefix, retention, and worker concurrency
- lease timing
- recurring schedule validation
- retention windows for scheduled task data

This keeps runtime behavior explicit and environment-safe.

## In Practice

A user-scheduled reminder follows this path:

1. task definition is persisted
2. the active scheduler host claims it when due
3. a scheduled execution record is created
4. the processor either emits a message or starts a run
5. conversation state is persisted normally
6. websocket and optional email delivery are projected from that result
7. execution history is retained and later cleaned by maintenance rules

That is why scheduled tasks now work *with* the existing backend architecture instead of beside it.
