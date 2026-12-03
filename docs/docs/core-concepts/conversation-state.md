---
sidebar_position: 6
---

# Conversation State

This document describes the first-party client runtime model for conversation summaries, unread state, explicit read timing, and account-scoped realtime user events.

It applies to Gaia web, desktop, and mobile clients.

## Overview

Conversation state in Gaia is split into two layers.

- conversation summaries: account-scoped metadata such as ordering, last activity, unread flags, and latest known message sequence
- conversation thread state: the persisted visible message tail for a specific open conversation

Clients should treat conversation summary reads as authoritative for account-level state and persisted thread reads as authoritative for visible in-conversation state.

The shared `/session` websocket is the primary first-party user-scoped transport for conversation summary projection and notification lifecycle updates. It is not a full conversation-thread transport.

## Glossary

- conversation summary: the lightweight account-level snapshot used to render a conversation row in the sidebar or conversation list, including ordering, activity, unread state, and summary version
- conversation thread state: the persisted message history and visible tail for a specific open conversation
- AI or content summary: a semantic summary of what the conversation is about; this document is not using the word `summary` in that sense

## First-party Client Runtime Flow

For first-party Gaia clients such as web, desktop, and mobile, the normal runtime flow should be:

1. authenticate and load the conversation list through `GET /conversations`
2. store the returned `continuation.userEvents.cursor` as the conversation-family continuation boundary for this shell hydration pass
3. hydrate `lastReadMessageSequence`, `latestMessageSequence`, and `hasUnread` from conversation summaries
4. keep one authenticated `/session` websocket open and subscribe to account-scoped user events for conversation summary projection events using the conversation family cursor captured from hydration
5. apply projection payloads from that stream directly to local summary state when they are present
6. fall back to authoritative `GET /conversations` reconciliation only for reconnect recovery, legacy or partial event payloads, or other uncertain states
7. when the user opens a conversation, hydrate its persisted message tail if the client does not already know the visible persisted boundary
8. if the open conversation is behind summary metadata, refetch persisted messages for that thread before deciding unread is resolved
9. send `POST /conversations/:id/read` only when the active conversation has `hasUnread === true` and the client can point to a concrete highest visible persisted message sequence
10. update local read state immediately after the explicit read call is issued, then confirm against the backend response
11. keep background conversations unread until the user actually opens them and the client resolves their persisted visible tail

## Summary State vs Thread State

Conversation summaries are responsible for:

- sidebar ordering
- `lastActivityAt`
- `lastActivityType`
- `summaryVersion`
- `latestMessageSequence`
- `lastReadMessageSequence`
- `hasUnread`

Thread state is responsible for:

- persisted visible messages for the active conversation
- determining the highest visible persisted message sequence
- deciding when the active thread has enough information to send explicit mark-read

These concerns should stay separate.

Background activity may update summary state without advancing thread read ownership.

`summaryVersion` is a backend-authored per-user projection version for that conversation summary. Clients should treat it as ordering metadata for summary convergence, not as a message sequence or thread-history cursor.

In practical terms, `summaryVersion` answers: "which summary snapshot is newer for this user?" If one tab has version 12 for a conversation summary and another event arrives with version 10, version 10 is stale and should not overwrite the newer summary. It is not the number of messages in the thread and it does not identify a specific message.

## Explicit Read Timing

Clients should send `POST /conversations/:id/read` only when:

1. the conversation is active
2. the client knows the persisted visible tail for that conversation
3. the conversation currently has `hasUnread === true`
4. the client can compute the highest visible persisted message sequence

Clients should not send mark-read because of:

- speculative streaming deltas
- transport delivery success
- run creation
- conversation reorder-only activity
- background activity in another thread

For self-authored persisted user messages, the backend advances the owner's implicit read cursor before publishing the visible activity projection. That lets the summary projection already reflect `hasUnread: false` for the sender without requiring a follow-up explicit `/read` just because the sender's own message was saved.

## User Event Stream

`/session` with `user_events.subscribe` is the account-scoped user-event hook for first-party clients.

For shell hydration, clients should subscribe with family-specific cursors instead of a single flat replay cursor. In practice, that means conversation summary hydration through `GET /conversations` should feed `payload.cursors.conversation` on the subsequent `/session` subscribe.

The backend emits user-scoped metadata events when a conversation is:

- created
- updated
- deleted
- advanced by visible message activity
- advanced by explicit or implicit read-state changes

Each `conversation.metadata.updated` event should carry a user-scoped conversation summary projection, including unread state and the latest persisted message sequence known to the backend for that user.

Those projection payloads also carry `summaryVersion`, which is persisted per user in conversation participant state so HTTP summary reads and realtime events converge on the same ordering model across web, mobile, and desktop clients.

The same payloads may also carry origin metadata such as `clientMutationId`. That value is just a request-correlation token generated by the originating client so it can recognize its own echoed create event. It is not part of the durable conversation model and it does not affect how the conversation is created.

Clients should apply those summary projections directly and reserve `GET /conversations` for reconnect recovery, fallback, or other uncertain states.

`GET /conversations` now returns a wrapper payload:

```json
{
	"conversations": [
		{
			"id": "conversation-1",
			"summaryVersion": 42,
			"latestMessageSequence": 19,
			"lastReadMessageSequence": 18,
			"hasUnread": true
		}
	],
	"continuation": {
		"userEvents": {
			"cursor": 1284
		}
	}
}
```

That cursor is the continuation boundary for the `conversation` user-event family. Clients should store `continuation.userEvents.cursor` after hydration and use it when subscribing to `/session`.

The event stream is still intentionally scoped to summary state only. It should not replace authoritative thread reads or run event streams.

The same user-event channel also carries `notification.*` events for notification-center lifecycle changes. Those events share the account-scoped `/session` websocket, but they do not change the rule that conversation thread hydration must still come from thread-focused APIs.

## Active Thread Hydration

Summary projections tell the client that a conversation has changed, but they do not replace the persisted thread read for the active conversation.

For an active conversation, the normal rule is:

1. apply the summary projection from the account-scoped user-event channel on `/session`
2. compare `latestMessageSequence` from the summary against the highest persisted message sequence the client has already loaded for that thread
3. if the summary says the thread has newer persisted messages than the active view currently holds, fetch `GET /conversations/:id/messages`
4. once the client knows the visible persisted tail, send `POST /conversations/:id/read` if the conversation is still unread

This is why an active conversation may still call `GET /conversations/:id/messages` after an `activity` event. The event updates the summary immediately, but the message fetch is still the authoritative way to hydrate the actual thread contents.

That division is intentional:

- user events are the account-scoped summary projection channel
- `GET /conversations/:id/messages` is the authoritative thread hydration API
- `POST /conversations/:id/read` is the explicit read-ownership boundary once the visible persisted tail is known

## Scheduled Task Activity

Scheduled task activity fits into the same runtime flow.

1. a scheduled task persists a visible message or dispatches a run that eventually persists visible messages
2. the backend updates conversation activity and unread state exactly like interactive chat
3. the backend publishes a user-scoped summary projection event on the account-scoped user-event channel over `/session`
4. the client applies that projection so the sidebar can show ordering changes and unread dots without a full summary refetch
5. if the scheduled-task-updated conversation is active, the client hydrates the newer persisted tail for that thread if needed
6. once the active thread has a known visible persisted tail, the client can send the normal explicit `/read` request and clear unread

This is why first-party clients do not need a separate scheduled-task unread model. Scheduled task output reuses the normal conversation activity, unread, and explicit read boundaries.

## Optimization Boundaries

Clients may optimize local reconciliation behavior, but only if they keep the same authoritative model.

Safe low-risk optimizations include using origin metadata such as `clientMutationId` to identify local echoes and keeping refetch as a fallback rather than the default path.

Origin metadata correlates a request with its transport events, such as matching `POST /conversations` with the resulting user event. First-party SDKs may send it in request headers. It is request-scoped and must not be persisted as Conversation state.

`clientMutationId` specifically is a client-generated correlation token for a local mutation attempt. In the current flow, the frontend generates it when creating a conversation, sends it in the `Client-Mutation-Id` header, and the backend echoes it back in the event origin metadata so the client can tell "this created event is the echo of my own request".

- the active conversation already has locally confirmed fully read state for a matching `read_state` echo
- the current tab already created and inserted a conversation locally for a matching self-originated `created` echo

Clients should continue to reconcile through authoritative HTTP reads for:

- reconnect recovery
- uncertain or mismatched local state

That preserves correctness while reducing redundant summary refreshes to the exceptional path.

## Read Endpoint Semantics

`POST /conversations/:id/read` is not modeled as a trivial local cursor write.

The intended behavior for this endpoint is:

1. clamp the requested read-through sequence to the latest persisted message sequence
2. avoid regressing or duplicating read state if the participant is already caught up
3. persist the new read cursor when advancement is required
4. trigger an authoritative `read_state` summary projection so other tabs and clients can converge on the updated unread state

The endpoint now returns after the durable read cursor update succeeds. The follow-up projection publish runs off the HTTP critical path.

That means first-party clients should continue to apply local read-state updates immediately after issuing `/read` and treat the later `read_state` event as cross-tab and reconnect convergence rather than as the only source of truth for the initiating tab.

The important architectural property is that durable read state remains authoritative. The projection event is still required for other tabs and devices, but the request does not need to block on event fanout.