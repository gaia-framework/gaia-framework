---
sidebar_position: 6
---

# Conversation State

This document describes the first-party client runtime model for conversation summaries, unread state, explicit read timing, and account-scoped realtime user events.

The state model applies to web, desktop and mobile clients. The controls described below are from the web app.

## Pins and long chats

Choose **Pin chat** from a chat's menu to move it into **Pinned** above recent chats. The newest pin appears first. Choose **Unpin chat** to return it to its usual place in recent history. Pinning is private to your account. It leaves activity, unread state, project membership and [conversation recall](../using-gaia/conversation-recall.mdx#continuing-an-earlier-chat) unchanged. You can pin a Fresh chat and it stays Fresh.

Open a long chat at the latest messages. Use **Load earlier messages** and **Load newer messages** to browse. The web app keeps up to three pages in the browsing window and tracks live messages separately. **Jump to latest** brings you back to the current exchange.

On an answer with an **Earlier chat** button, select the title to preview the earlier message in place. **Open original message** navigates to that message in its chat. Use **Back to answer** to revisit the answer, then **Return to latest** to catch up. Reading a preview or landing on a cited message leaves the source chat's unread cursor alone.

See [SDK examples](./sdks.md#pins-and-message-pages) and [deployment controls](#deployment-controls) for client compatibility and rollback.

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
- `pinnedAt`, `pinRevision` and `messagePagingSupported` when supplied by the server

Thread state is responsible for:

- persisted visible messages for the active conversation
- determining the highest visible persisted message sequence
- deciding when the active thread has enough information to send explicit mark-read

These concerns should stay separate.

Background activity may update summary state without advancing thread read ownership.

`summaryVersion` is a backend-authored per-user projection version for that conversation summary. Clients should treat it as ordering metadata for summary convergence, not as a message sequence or thread-history cursor.

In practical terms, `summaryVersion` answers: "which summary snapshot is newer for this user?" If one tab has version 12 for a conversation summary and another event arrives with version 10, version 10 is stale and should not overwrite the newer summary. It is not the number of messages in the thread and it does not identify a specific message.

### Changing a pin

For an owned chat, send `PUT /conversations/:id/pin` with the desired `pinned` boolean and the last observed `pinRevision`. A revision of zero is valid. Omit the action if the server omits the revision. A successful response contains the conversation with an ISO timestamp in `pinnedAt` or `null` for an unpinned chat.

A change advances both the pin revision and summary version and publishes an `updated` projection. Requesting the current state again succeeds without changing the timestamp. A stale revision that would reverse another device's change returns HTTP 409. Refresh the summary and let the user decide again. An optional `clientMutationId` in the request body correlates the event with the local action.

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

The same payloads may carry `clientMutationId` so a client can recognize a create or pin event that originated in its own tab.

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
3. when following the latest messages, fetch the current page if the summary has advanced
4. once the client knows the visible persisted tail, send `POST /conversations/:id/read` if the conversation is still unread

Use `GET /conversations/:id/messages/page` when `messagePagingSupported` is true. Otherwise use the original `GET /conversations/:id/messages` array. A failed page request does not establish that the server lacks paging support.

That division is intentional:

- user events are the account-scoped summary projection channel
- a message read supplies authoritative thread contents
- `POST /conversations/:id/read` is the explicit read-ownership boundary once the visible persisted tail is known

### Page boundaries

The initial page ends at the newest message. Pages are chronological. Use at most one of `before`, `after` and `aroundMessageId` per request. Pass `olderCursor` as `before` or `newerCursor` as `after` and preserve the account, chat and `includeIntermediate` setting. A null cursor means that edge has been reached. Use the cursors even when a page contains fewer rows than requested.

The default limit is 50 messages, with a valid range of 1–100. The database also budgets 2 MiB of stored message content per page. A single oversized anchor is returned whole. This budget precedes media resolution and JSON serialization, so response size can differ.

`latestMessageSequence` describes the chat at read time. An older page can carry the same value as the latest page. Only acknowledge a visible, active view following the tail with `atLatest` true. Keep a source view separate even if it includes the last message.

## Deployment controls

Apply the backend migrations before enabling clients. They extend participant state, store answer source references and index messages that require full history processing. The stock backend sets all four `conversationNavigation` options to true. Change the environment for the relevant backend processes and restart them together.

| Setting | Environment variable | Effect of setting it to false |
| --- | --- | --- |
| `pins` | `CONVERSATION_PINS_ENABLED` | Omit pin fields and reject writes. Saved pins remain available when re-enabled. |
| `paging` | `CONVERSATION_PAGING_ENABLED` | Advertise `messagePagingSupported: false` so compatible clients use the array reader. The page route remains registered. |
| `budgetedHistory` | `CONVERSATION_BUDGETED_HISTORY_ENABLED` | Use the full history reader when preparing a Run. Model input limits still apply. |
| `continuation` | `CONVERSATION_CONTINUATION_ENABLED` | Disable continuation lookup and new conversation source annotations. Ordinary lookup still follows the [recall settings](../using-gaia/conversation-recall.mdx#user-preference-and-availability). |

### Troubleshooting

- **A control is missing.** Refresh conversation summaries and check the advertised fields. Older servers can omit both capabilities.
- **History changed.** On a page conflict (HTTP 409), discard the stale cursors and reload the latest page or the exact anchor. A deleted anchor or inaccessible source can return HTTP 404. Show the unavailable state and avoid substituting a nearby message.
- **An unread dot remains.** Return to the latest messages with the tab visible. Check that the page reached the tail before inspecting the explicit read request.
- **A question from a call is missing.** Check [pending voice sessions](../using-gaia/live/live-voice-operations.md#checking-previous-work-during-a-call) independently of the loaded message pages.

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

The frontend sends the token in the `Client-Mutation-Id` header for conversation creation and in the JSON body for a pin change. Two common cases allow the client to skip a summary refresh.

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
