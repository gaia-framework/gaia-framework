---
sidebar_position: 15
---

# Assistants


Assistants can opt into [Subagents](./subagents.md) with `delegation: { enabled: true }`. Conversations can override that default; omitted settings keep delegation disabled. Retained workers preserve their own conversation across tasks, while each new assignment rechecks the current parent's authority and the specialist's defaults. See [worker lifecycles and progress](./subagents.md#worker-and-run-lifecycles).
## Overview

In GAIA, an assistant is a durable agent identity and default configuration.

An assistant is not the execution record.
A run is the execution record.
A conversation is the durable thread.

The intended separation is:

- assistant: private user-owned identity, defaults, and tool defaults
- conversation: durable thread and memory boundary
- run: one execution inside that thread

This is the preferred design for assistant-style systems because it keeps thread ownership, execution, and durable results separate.

## Private Ownership

Persisted Assistants and Prompts are private resources. Every Assistant has a required `createdBy`
owner and every Prompt has a required `userId` owner. The backend applies that owner scope to list,
read, update, delete, Conversation creation, and Run execution. A request for another user's resource
returns `404` so the API does not disclose whether it exists.

There is no `visibility` field and no public Prompt or Assistant endpoint. Requests from stale clients
that still send `visibility` are rejected with `400` rather than silently changing meaning. If GAIA
adds a catalog later, publication will be modeled as a separate explicit resource with its own review,
versioning, and revocation lifecycle; it will not weaken ownership of the source Prompt or Assistant.

## Assistant Storage Model

Assistant instruction text is stored through the instructions system rather than duplicated inline in the assistants table.

The current shape is:

- the `assistants` table stores metadata plus `instructionsId`
- the `instructions` table stores the instruction text payload
- assistant reads hydrate `assistant.instructions` from the linked instruction row

That means callers can still work with `assistant.instructions` on returned assistant objects without caring about `instructionsId`, while storage stays normalized.

## Why `conversation.assistantId` Exists

When a conversation belongs to an assistant, `conversation.assistantId` is stored on the conversation.

This is intentional and preferred.

It means:

- the thread knows which assistant it belongs to
- runs created inside the thread inherit assistant-aware defaults
- the system does not need every run request to restate assistant identity
- assistant conversations behave like stable long-lived threads instead of stateless one-off calls

For assistant-style systems, this is usually the correct default.

Using only a run-level `assistantId` for normal assistant chat would weaken the thread model because the conversation itself would no longer say which assistant owns the thread.

## Assistant Conversation Flow

### 1. Assistant creation

When an assistant is created:

1. a user-owned instruction record is created transactionally
2. the assistant record is saved with `instructionsId`
3. assistant reads later hydrate `assistant.instructions`

### 2. Conversation creation

When a conversation is created with an `assistantId`:

1. the backend resolves the assistant
2. the conversation stores `assistantId`
3. the conversation snapshots explicit conversation instructions or user personalization through `instructionsId`
4. the Assistant remains the live owner of its identity through `assistants.instructionsId`

That usually includes:

- model
- thread personalization
- tool defaults

The conversation is now the durable assistant-bound thread.

### 3. Run creation

When a run is created for that conversation, the backend loads the current Assistant identity and
composes it with the selected invocation or Conversation customization.

Current resolution order is centralized across Runs, realtime, and scheduled execution paths:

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

After that, the authenticated user's adaptive memory baseline is appended as bounded contextual data and message history is trimmed before execution. The final instruction string is persisted with the Run, so recovery remains immutable while later Runs can use an updated Assistant. Small collections fit completely; larger collections use a deterministic newest-first baseline, with additional durable context available through `search_memories`. Memories do not replace or mutate the user's messages.

## Assistant Execution Through Runs

Assistant conversations use one execution flow:

1. create or use a conversation already associated with an assistant
2. create a run for that conversation
3. let the run system prepare assistant-aware execution context
4. let the run engine execute and stream durable events

The backend authorizes private Assistant access when the Conversation is created and again when a
Run resolves the bound Assistant. If the Assistant has been deleted or is no longer available, the
Run fails with a typed execution error rather than silently changing the Conversation identity.

## SSE and Result Behavior

For interactive clients using runs:

1. create the run
2. consume live events over SSE
3. retry SSE with replay if the connection drops
4. fall back to polling only when SSE recovery fails repeatedly
5. fetch the canonical final result from `/runs/:runId/result`

This keeps the live experience responsive without making a live SSE stream the source of truth.

## Design Guidance

Assign each responsibility to its owning resource:

- bind the assistant to the conversation
- execute work through runs
- keep Assistant identity on the Conversation instead of restating it on each Run

Conversation identity, memory and execution have separate lifecycles. Reuse the Conversation for later messages and create a new Run for each execution.
