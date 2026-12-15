---
sidebar_position: 3
---

# User Events and Notifications

GAIA uses one account-scoped user-event channel for first-party clients and layers durable notifications on top of that channel.

This keeps browser tabs, notification UI, and conversation summaries aligned without inventing separate realtime channels for each feature.

## First-Party User Event Transport

`/session` is the primary first-party live transport for account-scoped user events.

First-party clients connect one authenticated websocket to `/session`, then subscribe to account-scoped user events over that same channel.

The legacy `GET /users/me/events` SSE endpoint still exists as a compatibility path, but active first-party clients should treat the shared `/session` websocket as the default live transport.

It currently carries two event families:

- `conversation.*` events for sidebar summary projection and unread convergence
- `notification.*` events for notification-center lifecycle updates

It is not a full conversation-thread transport.

Thread hydration still comes from conversation and run APIs such as:

- `GET /conversations`
- `GET /conversations/:id/messages`
- run-specific realtime and recovery paths

For first-party clients, the intended frontend model is one shared `/session` websocket per signed-in app shell, with feature-level listeners faning out locally from the shared channel.

## Shell Hydration Continuation

GAIA first-party clients use cursor-aligned hydration instead of replay-from-zero.

The rule is:

1. hydrate each domain from its own authoritative HTTP endpoint
2. capture that domain's durable user-event continuation boundary from the same HTTP response
3. open `/session`
4. subscribe with family-specific cursors so replay begins after the hydrated boundary for each family

This avoids the old failure mode where a client hydrated current notifications or conversation summaries and then still replayed a long tail of already-reflected historical events.

The current cursor-bearing hydration responses are:

- `GET /conversations` returns `{ conversations, continuation: { userEvents: { cursor } } }`
- `GET /notifications` returns `{ notifications, unreadCount, continuation: { userEvents: { cursor } } }`

`continuation.userEvents.cursor` is the latest durable user-event sequence for that event family at the moment the hydration request begins. That means clients may see a small amount of safe overlap on reconnect, but they should not miss live changes across the hydration-to-subscribe boundary.

On these routes, `continuation` is not HTTP pagination metadata. It is the handoff boundary between authoritative HTTP shell hydration and subsequent `/session` live continuation.

- on `GET /conversations`, `continuation.userEvents.cursor` is the point after which the client should resume `conversation.*` user events
- on `GET /notifications`, `continuation.userEvents.cursor` is the point after which the client should resume `notification.*` user events

GAIA explicitly does not use a giant `/shell/bootstrap` blob for this. Conversation summaries and notifications stay domain-owned and independently hydratable.

## Delivery Model

GAIA supports multiple transport shapes over the same user-event contract.

### Direct mode

In simple deployments, the backend dispatches events directly to connected subscribers.

This is the lowest-complexity path and works when the backend is effectively acting as both the API host and the event fanout host.

### Durable mode

When durable user events are enabled, the backend appends the event to the durable store and also attempts immediate live publish.

That means the normal path is:

1. persist the user event
2. claim that row with a short database lease
3. publish it immediately to any live subscriber
4. mark the claimed row delivered, or defer it for worker replay

Immediate publication and the delivery worker use the same claim operation, so two processes
cannot concurrently publish the same row. Claims also serialize each user's undelivered sequence
while allowing different users to publish in parallel, so a newer event cannot advance a client
cursor ahead of an older deferred event. A provider publish may still succeed before its
acknowledgement is lost; delivery is therefore at least once, and subscribers must suppress replay
by durable event ID and sequence.

Standalone direct mode remains worker-free. Standalone durable mode hosts the delivery worker
inside the combined process. Distributed mode hosts it only in worker pods.

The durable path exists so account-scoped events survive reconnects and process restarts without forcing first-party clients to depend on best-effort transient fanout alone.

## Conversation Event Model

Conversation events are projection events, not raw thread deltas.

The important event types are:

- `conversation.metadata.updated`
- `conversation.deleted`

`conversation.metadata.updated` carries a user-scoped summary projection that includes fields such as:

- `summaryVersion`
- `lastActivityAt`
- `lastActivityType`
- `latestMessageSequence`
- `lastReadMessageSequence`
- `hasUnread`

Clients should apply those projections directly to account-level summary state and use HTTP reads only for recovery, fallback, or uncertain local state.

## Notification Event Model

Notifications are durable rows, not transient toast-only signals.

The notification application service writes notification state to the notifications store and emits user events for lifecycle changes.

Current notification event types are:

- `notification.created`
- `notification.updated`
- `notification.read`
- `notification.unread`
- `notification.archived`
- `notification.deleted`

The created and updated events carry the current notification summary payload. Read, unread, archived, and deleted events carry lightweight state-change payloads keyed by notification id.

That lets first-party clients update their local notification center incrementally while keeping `GET /notifications` style reads authoritative for full hydration and reconnect recovery.

`GET /notifications` may return only the notification slice the shell chooses to hydrate, while `unreadCount` is still the authoritative account-wide unread total for the notification center. Clients must not recompute the badge exclusively from the currently loaded slice or they will drift whenever the hydrated list is truncated.

## Current Built-In Notification Producers

GAIA intentionally emits notifications only for high-signal asynchronous or security-relevant events.

Current built-in producers are:

- scheduled task completed
- scheduled task failed
- scheduled task cancelled
- account-access recovery approved
- account-access recovery rejected
- password changed
- passkey enrolled
- passkey revoked
- TOTP enrolled
- TOTP disabled
- tool approval required

These map to durable notification types such as:

- `scheduled_task.completed`
- `scheduled_task.failed`
- `scheduled_task.cancelled`
- `account_access_recovery.approved`
- `account_access_recovery.rejected`
- `security.password_changed`
- `security.passkey_enrolled`
- `security.passkey_revoked`
- `security.totp_enrolled`
- `security.totp_disabled`
- `integration.connected`
- `integration.disconnected`
- `integration.reconnect_required`
- `security.password_reset_requested`
- `security.password_reset_completed`
- `tool_approval.required`

Routine conversation churn, unread flips, sidebar reordering, and other high-frequency thread activity intentionally do not create notification rows.

Those flows already converge through conversation summary projection and would be too noisy as notification-center items.

Conversation-response notifications are the exception only when the response is meaningfully out-of-band. If the user is already actively engaged in that same conversation, suppress the durable notification rather than create it and mark it read afterward.

Tool-approval notifications are also conversation-scoped, but they represent an action-required pause rather than a completed assistant response. When a run parks at `approval.required`, GAIA may create a durable `tool_approval.required` notification with a deep link back to the conversation and run approval. The notification must not include raw tool arguments. It should carry only safe routing metadata such as `conversationId`, `runId`, `approvalRequestId`, gated tool count, and safe tool names. When the approval is approved, rejected, cancelled, expired, or otherwise resolved, the corresponding notification should be archived so the notification center does not show stale action-required items.

## Producer Rules

Notification producers should follow these rules:

- create durable notifications only for events a user is likely to care about later
- reuse the shared notification service instead of bypassing it with custom user-event payloads
- treat notification creation as best-effort when the primary user action must still succeed without it
- avoid using notifications as a substitute for durable conversation state, email delivery, or audit history

In practice, that means account-security changes and asynchronous scheduled-task outcomes are good notification candidates, while ordinary conversation activity is not.

## Channel Policy

GAIA treats unread state, durable notifications, in-app toast, and push as separate concerns.

### Unread state

Unread state belongs to conversation summary projection.

Use it for:

- sidebar badges
- ordering and last-activity hints
- per-conversation catch-up state

Unread state is high-frequency and should not be mirrored into durable notifications by default.

### Durable notification center

Durable notifications are for events users may need to revisit later, even after reconnect, refresh, or device changes.

Use durable notifications for:

- security-sensitive account changes
- asynchronous job outcomes
- integration lifecycle and reconnect-required states
- account-recovery decisions

Do not use durable notifications for normal reply traffic, typing-adjacent activity, or routine cross-conversation assistant responses unless the product explicitly treats those responses as long-running outcome events.

### In-app toast

Toast is a foreground delivery layer for signed-in clients that already have the app open.

Toast should be:

- optional per user
- low-latency and non-authoritative
- derived from durable notification creation, not a separate source of truth

Current frontend behavior is:

- toast is shown only from live `notification.created` events on the signed-in frontend shell
- toast is shown only when the saved category has `toast = true`
- toast is shown only while the document is visible in the foreground

If the app is open in a visible tab and a matching live event arrives, the user gets toast without needing any push endpoint at all.

For conversation-response notifications, foreground clients should still suppress the toast/banner when the user is already focused on that exact same conversation. That foreground suppression is only a defense-in-depth UX rule. The primary policy remains backend-side suppression of durable notification creation when presence says the user is strongly engaged with the target conversation.

GAIA now stores per-user notification channel preferences for toast and push under `GET/PATCH /notifications/preferences`, backed by a shared `user_preferences` record keyed by user id.

Initial preference categories are:

- `scheduled_tasks`
- `security`
- `account_recovery`
- `integrations`
- `conversation_responses`
- `tool_approvals`

All toast and push categories default to `false`.

That storage model is intentionally generic: `user_preferences` stores one JSON preferences document per user, and each preference domain should own a namespaced section inside that document such as `preferences.notifications` rather than creating one table or one column per preference type.

### Push

Push is an out-of-app delivery layer, not a replacement for notification persistence.

Current backend behavior is:

- push delivery runs when a durable notification is created
- push delivery runs only when the saved category has `push = true`
- push delivery fans out to the user's registered active endpoints for each supported provider
- push delivery does not check browser tab visibility or whether the web app is already open
- endpoint registration uses a conflict-safe database upsert, so concurrent API pods converge on
  one endpoint record
- delivery failures increment atomically; disabling is derived from the resulting shared count,
  while a successful delivery resets failure state without allowing an older write to win

That means push is the channel for background, minimized, or closed-app delivery. On the web this is handled through the browser service worker and system notification surface, not the in-app toast component.

If a user enables both toast and push for the same category, both channels are eligible. In the current implementation:

- the visible web app can show toast from the live `user_events.event` message on `/session`
- the backend can also send web push for the same durable notification

Whether the user perceives both at the same moment depends on browser and OS behavior, but the backend does not currently suppress push just because the tab is already open.

## Shared Session Channel

GAIA uses one authenticated WebSocket route at `/session` for first-party active-session transport.

That shared session channel now carries both:

- volatile live presence for active-session attention signals
- account-scoped user events for unread, notification, and summary convergence

The existing `/realtime` websocket route remains separate and continues to be reserved for provider realtime audio and voice-style sessions.

The `/session` websocket currently accepts:

- `presence.hello`
- `presence.update`
- `presence.heartbeat`
- `user_events.subscribe`
- `ping`

For user-event continuation, `user_events.subscribe` accepts a cursor map:

```json
{
	"type": "user_events.subscribe",
	"payload": {
		"cursors": {
			"conversation": 1284,
			"notification": 912
		}
	}
}
```

The legacy flat `afterSequence` shape still exists as a compatibility fallback, but first-party clients should prefer family-specific cursors.

Replay and live publish still use the same durable per-user sequence stream under the hood. The server filters delivery by family cursor rather than inventing a separate transport or per-domain websocket.

The server responds with:

- `session.connected`
- `ack`
- `user_events.event`
- `user_events.replay`
- `pong`
- `error`

Presence is stored as volatile per-session confidence keyed by `userId + deviceId + sessionId`, not as durable user truth.

When Redis is enabled, presence snapshots are shared through Redis so multiple API instances can make the same suppression decision.

When Redis is disabled, GAIA falls back to an in-memory per-process presence store with the same TTL and sequencing rules. That fallback preserves Stage 1 behavior for single-process deployments, but it is intentionally not cross-instance.

The Redis snapshot model is:

- key: `presence:{userId}:{deviceId}:{sessionId}`
- value: latest accepted snapshot plus `serverSeenAt`
- TTL: 45 seconds
- suppression trust window: 10 seconds

The current web client sends a heartbeat every 12 seconds.

That means the intended operating envelope is:

- the backend keeps recent presence state around for 45 seconds
- push suppression trusts only snapshots seen within the last 10 seconds
- the client heartbeat cadence is fast enough to keep an active session inside that trust window during normal operation

Push suppression is intentionally biased toward sending.

Current behavior is:

- the `/session` websocket is the primary first-party live transport for presence and account-scoped user events
- `GET /users/me/events` remains available as a compatibility SSE path
- only conversation-scoped action/outcome push delivery, currently `conversation_response.*` and `tool_approval.*`, checks live presence before fanout
- suppression occurs only when a very recent session shows strong engagement on the exact target conversation

For web clients, strong engagement means the same conversation is open and the snapshot is fresh, visible, and either focused or very recently interacted with.

For iOS clients, the current Stage 1 backend rule is simpler: the snapshot must target the same conversation, report `appState = foreground`, and be fresh within the 10-second trust window.

For WinUI clients, the snapshot must target the same conversation, report `appState = foreground`, be fresh within the 10-second trust window, and set `hasFocus = true`.

If presence is missing, stale, uncertain, on a different conversation, or otherwise weak, GAIA sends the push.

## Event Evolution Policy

User-event payloads are a platform contract for first-party clients, not just an implementation detail.

The compatibility rules are:

- additive fields are allowed within the same event type and payload version
- clients must ignore unknown fields they do not understand
- removing a required field, changing the meaning of an existing field, or changing replay semantics is a breaking change
- breaking changes should use either a new event type or a new payload version with a compatibility rollout plan
- producer rollouts must remain backward-compatible until all first-party clients that consume the contract have been updated

`payloadVersion` exists to support that discipline, but the field alone is not the policy. The policy is that payload evolution must be intentional, documented, and backward-compatible by default.

## Idempotency Contract

Reconnect overlap and duplicate delivery are expected conditions for `/session`, not exceptional failures.

First-party clients should therefore treat user-event handling as idempotent by design:

- replayed and live events may overlap around reconnect or hydration boundaries
- the same logical state change may be observed more than once
- client handlers should safely ignore duplicate state transitions that have already been applied
- local optimistic mutations should tolerate later websocket echoes of the same durable outcome

This is a platform guarantee expectation, not just a web-client implementation detail.

## Presence Policy

Presence is an advisory attention signal, not a hard correctness dependency.

The backend may use very recent same-conversation presence to suppress durable conversation-response notifications or push fanout, but that suppression must fail safe:

- strong, fresh presence may reduce notification noise
- stale, missing, weak, or conflicting presence must not block delivery
- reconnect or temporary transport loss should bias toward sending the notification rather than assuming engagement that cannot be proven

In practice, that means presence should improve UX, not become the only source of truth for whether a durable notification exists.

## Session Channel Client Contract

Presence on `/session` is intentionally a volatile attention signal, not a durable session ledger.

Clients should treat `/session` as a best-effort channel for "is this user actively engaged with this conversation right now?" rather than as a source of authoritative long-term session history.

At the same time, clients should also treat `/session` as the primary live transport for account-scoped user events. Presence and user events share a socket, but they are still separate message families with separate semantics.

### Authentication

The `/session` websocket is authenticated.

Current backend auth precedence is:

1. explicit `token` query parameter
2. `Authorization: Bearer ...` header when the client can set one during websocket connect
3. same-origin `accessToken` cookie on the websocket upgrade request

In practice:

- the web app can rely on same-origin cookie auth when the browser session is cookie-backed
- the web app may also pass `token` in the URL when it is operating with a bearer token in memory
- native mobile and desktop clients should normally send the GAIA access token explicitly during websocket connect

For first-party mobile and desktop clients, this `/session` contract is the canonical websocket shape for account-scoped user events plus active-session presence.

## Migration Notes

This is the intended migration path for mobile and any remaining first-party shells that still use flat replay.

### Before

- hydrate notifications from `GET /notifications`
- hydrate conversation summaries from `GET /conversations`
- connect `/session`
- subscribe with one flat `afterSequence`
- suppress or reconcile duplicate events in client code after replay

### After

- hydrate notifications from `GET /notifications` and store `continuation.userEvents.cursor`
- hydrate conversation summaries from `GET /conversations` and store `continuation.userEvents.cursor`
- connect `/session`
- subscribe once with `payload.cursors.notification` and `payload.cursors.conversation`
- treat replay as true gap recovery after the hydrated boundary, not as a second source of old shell state

### Mobile Client Checklist

- update notifications list parsing to read `continuation.userEvents.cursor`
- update conversation list parsing to read `continuation.userEvents.cursor`
- track one cursor per user-event family, not one global flat cursor for shell state
- subscribe to `/session` with `payload.cursors`
- continue to apply `conversation.metadata.updated` by `summaryVersion`
- continue to treat `GET /conversations/:id/messages` and run recovery as separate from shell hydration

### Identity Fields

Clients are responsible for two different identifiers:

- `deviceId`: stable per installed app or browser profile
- `sessionId`: stable for the lifetime of one live app session

Presence also now carries two different client descriptors:

- `platform`: the concrete runtime implementation, such as `web`, `ios`, or `winui`
- `clientClass`: the broader client surface, currently `web`, `mobile`, or `desktop`

The backend separately creates its own websocket `connectionId` and returns it in `session.connected`.

This split is intentional:

- `sessionId` represents the logical client session
- `connectionId` represents one concrete transport connection

That allows reconnects to preserve logical session identity while still letting the backend distinguish old and new sockets.

### Presence Messages

The accepted Stage 1 presence messages are:

- `presence.hello`
- `presence.update`
- `presence.heartbeat`

All three use the same payload shape:

```json
{
	"deviceId": "stable-device-id",
	"sessionId": "stable-live-session-id",
	"platform": "web | ios | winui",
	"clientClass": "web | mobile | desktop",
	"appState": "foreground | background | inactive",
	"activeConversationId": "conversation-id-or-null",
	"visibilityState": "visible | hidden | prerender | null",
	"hasFocus": true,
	"lastInteractionAt": "2026-04-19T02:31:03.521Z",
	"seq": 42
}
```

### Sequencing Rules

`seq` must be a monotonically increasing non-negative integer within a given `deviceId + sessionId` stream.

The backend stores only the latest accepted snapshot for `userId + deviceId + sessionId` and rejects stale out-of-order snapshots with reason `stale_sequence`.

Clients should:

- start at `0` or `1`
- increment on every presence message
- keep incrementing across reconnects while the same logical `sessionId` is still active
- create a new `sessionId` when starting a truly new live app session

### Recommended Client Semantics

For first-party clients, the intended meanings are:

- `foreground`: the app is actively in front of the user
- `inactive`: the app is visible but not meaningfully focused for user interaction
- `background`: the app is not currently visible to the user

Recommended Stage 1 platform behavior:

- web: set `platform = web`, `clientClass = web`, `visibilityState` from browser visibility APIs, and `hasFocus` from document/window focus
- ios: set `platform = ios`, `clientClass = mobile`, and use `appState` as the primary signal; `visibilityState` may be `null`; `hasFocus` can remain `true` while foregrounded and `false` otherwise
- winui: set `platform = winui`, `clientClass = desktop`, and use `appState` plus window activation/focus to keep `hasFocus` meaningful

For future native clients such as Electron, MAUI, or WPF, prefer keeping `platform` runtime-specific and mapping the broader surface through `clientClass = desktop` rather than collapsing everything into `platform = desktop`.

### iOS Example Sequence

An iOS client can treat one foregrounded app run as one logical `sessionId` and keep incrementing `seq` for every presence message until that live session ends.

Example lifecycle for one app session:

1. App becomes active and connects `/session`
2. User opens conversation `conv-123`
3. App briefly becomes inactive because an OS overlay or interruption appears
4. App returns active
5. App moves to background

Example message sequence:

```json
{ "type": "presence.hello", "payload": { "deviceId": "ios-device-1", "sessionId": "ios-session-1", "platform": "ios", "clientClass": "mobile", "appState": "foreground", "activeConversationId": null, "visibilityState": null, "hasFocus": true, "lastInteractionAt": "2026-04-19T03:00:00.000Z", "seq": 1 } }
{ "type": "presence.update", "payload": { "deviceId": "ios-device-1", "sessionId": "ios-session-1", "platform": "ios", "clientClass": "mobile", "appState": "foreground", "activeConversationId": "conv-123", "visibilityState": null, "hasFocus": true, "lastInteractionAt": "2026-04-19T03:00:04.000Z", "seq": 2 } }
{ "type": "presence.update", "payload": { "deviceId": "ios-device-1", "sessionId": "ios-session-1", "platform": "ios", "clientClass": "mobile", "appState": "inactive", "activeConversationId": "conv-123", "visibilityState": null, "hasFocus": false, "lastInteractionAt": "2026-04-19T03:00:04.000Z", "seq": 3 } }
{ "type": "presence.update", "payload": { "deviceId": "ios-device-1", "sessionId": "ios-session-1", "platform": "ios", "clientClass": "mobile", "appState": "foreground", "activeConversationId": "conv-123", "visibilityState": null, "hasFocus": true, "lastInteractionAt": "2026-04-19T03:00:07.000Z", "seq": 4 } }
{ "type": "presence.update", "payload": { "deviceId": "ios-device-1", "sessionId": "ios-session-1", "platform": "ios", "clientClass": "mobile", "appState": "background", "activeConversationId": "conv-123", "visibilityState": null, "hasFocus": false, "lastInteractionAt": "2026-04-19T03:00:07.000Z", "seq": 5 } }
```

Notes for iOS implementation:

- keep `deviceId` stable across launches for one installed app instance
- keep `sessionId` stable only for the lifetime of one live app session
- increment `seq` on every message, including reconnects that reuse the same logical session
- set `activeConversationId` to `null` when the user is not currently looking at a conversation thread
- treat `inactive` as transient interruption state, not as equivalent to background

### Server Responses

The server may respond with:

- `session.connected` when the websocket is accepted
- `ack` after each accepted or rejected presence message
- `user_events.event` for replayed or live account-scoped user events
- `user_events.replay` after replay catch-up completes for a subscription request
- `pong` in response to `ping`
- `error` for malformed or unsupported messages

### User Event Subscription Messages

Clients subscribe to account-scoped user events by sending:

```json
{
	"type": "user_events.subscribe",
	"payload": {
		"afterSequence": 123
	}
}
```

`afterSequence` is optional.

Use it to resume from the latest user-event sequence the client has already applied locally. On reconnect, first-party clients should send the highest applied sequence they have, then continue consuming `user_events.event` messages from that point forward.

The server delivers user events as:

```json
{
	"type": "user_events.event",
	"payload": {
		"replayed": false,
		"event": {
			"id": "event-124",
			"userId": "user-1",
			"sequence": 124,
			"family": "notification",
			"type": "notification.created",
			"aggregateType": "notification",
			"aggregateId": "notification-1",
			"payloadVersion": 1,
			"payload": {},
			"occurredAt": "2026-04-19T03:00:07.000Z",
			"createdAt": "2026-04-19T03:00:07.000Z"
		}
	}
}
```

After replay catch-up completes, the server sends:

```json
{
	"type": "user_events.replay",
	"payload": {
		"afterSequence": 123,
		"replayedCount": 4,
		"lastSequence": 127,
		"completed": true,
		"serverTime": "2026-04-19T03:00:08.000Z"
	}
}
```

An `ack` payload includes:

- `ackedType`
- `accepted`
- `reason`
- `seq`
- `serverTime`

### Disconnect and Retry Behavior

Clients should retry transient websocket failures.

Clients should not aggressively retry authentication failures such as expired JWTs. In the current first-party web implementation, auth-failure close codes stop the reconnect loop until auth state changes.

Mobile clients should treat `/session` disconnects as normal operating conditions rather than exceptional failures. Native mobile apps may be suspended, backgrounded, interrupted by OS overlays, or moved between network transports without warning.

The recommended mobile reconnect policy is:

- keep `deviceId` stable for the installed app instance
- reuse the same `sessionId` when reconnecting during the same foreground app session
- create a new `sessionId` after a cold start, process restart, sign-in boundary, or truly new live app session
- keep incrementing presence `seq` across reconnects that reuse the same `sessionId`
- refresh auth before retrying when the close or connection failure indicates authentication or policy failure
- retry transient network closes with bounded backoff instead of tight loops
- rehydrate authoritative shell state before subscribing when local cursors are missing, stale, or the app was suspended long enough that in-memory state may no longer be trustworthy
- resubscribe with family-specific `payload.cursors` for `conversation` and `notification` whenever those cursors are available

That policy keeps reconnects cheap for brief mobile interruptions while preserving correctness after longer sleeps, token changes, or process loss.

### What Presence Is Used For

Presence currently influences conversation-scoped notification noise reduction: whether durable `conversation_response.*` and `tool_approval.*` notifications should be created or fan out as push while the user is already strongly engaged with that same conversation.

Presence does not currently:

- act as a durable replacement for the user-event store
- persist durable session history in the database
- act as a source of truth for account login/session audit records
- guarantee suppression of every notification when the app is open

That narrow scope is intentional and is the contract mobile clients should target first.

GAIA provides a notification endpoint registry for user-scoped push-capable devices and browser subscriptions.

The current backend shape is:

- `notification_push_endpoints` stores one row per user/device/provider registration
- `GET /notifications/push/config` returns authenticated push capability metadata. When direct APNs is configured, `apns` contains `enabled`, `teamId`, `bundleId` and `environment` (sandbox or production). Apple clients compare these values with the installed build before enrolling. Keep the APNs signing key on the sending deployment. Independently signed forks use their own Apple credentials. Unrelated servers can still deliver notifications through the in-app inbox.
- `GET /notifications/push/endpoints` lists the current signed-in user's registered endpoints
- `POST /notifications/push/endpoints` upserts a user endpoint registration
- `POST /notifications/push/endpoints/unregister` removes a registration by `(provider, deviceId)`
- `DELETE /notifications/push/endpoints/:endpointId` removes a specific endpoint row

With the default backend API base path, the full first-party routes are:

- `GET /api/v1/notifications/push/config`
- `GET /api/v1/notifications/push/endpoints`
- `POST /api/v1/notifications/push/endpoints`
- `POST /api/v1/notifications/push/endpoints/unregister`
- `DELETE /api/v1/notifications/push/endpoints/:endpointId`

Provider fanout is resolved per endpoint and currently includes:

- browser/web push through VAPID
- APNs device-token delivery
- Windows App SDK / WNS delivery for native WinUI desktop apps

Before any out-of-app delivery attempt, the dispatcher resolves the notification category and checks the stored user preference under `preferences.notifications[category].push`.

That means browser push, iOS native push, Windows native push, and future Android push all share the same durable notification source of truth and the same preference gate.

For browser clients specifically:

- the frontend registers a service worker at `/push-sw.js`
- enabling a push toggle in Settings requests browser notification permission and registers the current browser subscription
- if permission has already been granted, the app silently reconciles the browser subscription on load whenever any push category is enabled

Browser web push uses a VAPID key pair owned by the backend. Generate that pair once per environment with:

```bash
npx web-push generate-vapid-keys
```

Then store the result in backend config as:

- `notifications.push.webPush.publicKey`
- `notifications.push.webPush.privateKey`
- `notifications.push.webPush.subject`

The `subject` is the VAPID contact URI for the push sender. In practice this should usually be a team-owned mailbox such as `mailto:platform@example.com`, not an individual address.

## Client Registration Contract

Every client that wants out-of-app push delivery talks to the same backend registration API.

The common request shape for `POST /api/v1/notifications/push/endpoints` is:

```json
{
	"provider": "web_push | apns | windows_push",
	"deviceType": "browser | ios | desktop",
	"deviceId": "client-managed-stable-device-id",
	"address": "provider-specific-address",
	"subscription": {},
	"userAgent": "optional user agent or client descriptor",
	"metadata": {}
}
```

Semantics of the common fields:

- `provider`: which backend delivery adapter should be used
- `deviceType`: coarse client family for diagnostics and later policy decisions
- `deviceId`: stable client-managed identifier used for upsert and unregister-by-device
- `address`: provider-specific delivery address such as a browser subscription endpoint, APNs device token, or WNS channel URI
- `subscription`: provider-specific structured data that the adapter may need at delivery time
- `userAgent`: optional descriptive client string
- `metadata`: optional provider-specific or app-specific diagnostics

The backend treats registration as an upsert keyed by `(userId, provider, deviceId)`. That means the client should reuse the same `deviceId` for the same logical installation and submit updated `address` or `subscription` values when they change.

## Browser Web Push Flow

Browser web push uses the frontend helper at
`apps/frontend/src/lib/notifications/browserPush.ts`.

The browser flow is:

1. Call `GET /api/v1/notifications/push/config`.
2. Confirm `webPush.enabled === true` and read `webPush.publicKey`.
3. Register the frontend service worker at `/push-sw.js`.
4. Request browser notification permission.
5. Call `PushManager.subscribe(...)` with the VAPID public key.
6. POST the resulting subscription to `POST /api/v1/notifications/push/endpoints`.

The request body sent by the browser looks like:

```json
{
	"provider": "web_push",
	"deviceType": "browser",
	"deviceId": "browser-uuid",
	"address": "https://fcm.googleapis.com/fcm/send/... or another browser endpoint",
	"subscription": {
		"endpoint": "https://...",
		"expirationTime": null,
		"keys": {
			"p256dh": "...",
			"auth": "..."
		}
	},
	"userAgent": "browser user agent",
	"metadata": {
		"permission": "granted",
		"language": "en-US"
	}
}
```

The browser unregister flow is:

1. unsubscribe the local `PushSubscription`
2. call `POST /api/v1/notifications/push/endpoints/unregister`

with:

```json
{
	"provider": "web_push",
	"deviceId": "browser-uuid"
}
```

## Native iOS APNs Flow

For a native Swift iOS app, the client-side responsibilities are simpler than the browser:

1. Ask iOS for notification authorization.
2. Register with APNs.
3. Receive the APNs device token in the app.
4. Convert the device token to the canonical hex string you want the backend to store.
5. POST that token to `POST /api/v1/notifications/push/endpoints`.

The APNs request body should look like:

```json
{
	"provider": "apns",
	"deviceType": "ios",
	"deviceId": "ios-installation-id",
	"address": "<apns-device-token-hex>",
	"subscription": {
		"deviceToken": "<apns-device-token-hex>",
		"bundleId": "com.gaia.ios"
	},
	"userAgent": "gaia-ios/1.0",
	"metadata": {
		"platform": "ios",
		"appVersion": "1.0.0",
		"environment": "sandbox or production"
	}
}
```

Example Swift registration flow:

```swift
import Foundation
import UIKit

struct PushEndpointRegistration: Encodable {
	let provider: String
	let deviceType: String
	let deviceId: String
	let address: String
	let subscription: [String: String]
	let userAgent: String
	let metadata: [String: String]
}

func registerApnsDeviceToken(
	deviceToken: Data,
	authToken: String,
	installationId: String
) async throws {
	let tokenHex = deviceToken.map { String(format: "%02x", $0) }.joined()

	let payload = PushEndpointRegistration(
		provider: "apns",
		deviceType: "ios",
		deviceId: installationId,
		address: tokenHex,
		subscription: [
			"deviceToken": tokenHex,
			"bundleId": Bundle.main.bundleIdentifier ?? "com.gaia.ios"
		],
		userAgent: "gaia-ios/1.0",
		metadata: [
			"platform": "ios",
			"appVersion": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown",
			"environment": "sandbox"
		]
	)

	var request = URLRequest(url: URL(string: "https://your-backend.example.com/api/v1/notifications/push/endpoints")!)
	request.httpMethod = "POST"
	request.setValue("application/json", forHTTPHeaderField: "Content-Type")
	request.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
	request.httpBody = try JSONEncoder().encode(payload)

	let (_, response) = try await URLSession.shared.data(for: request)
	guard let httpResponse = response as? HTTPURLResponse, (200...299).contains(httpResponse.statusCode) else {
		throw NSError(domain: "PushRegistration", code: 1)
	}
}
```

Click or tap handling convention for iOS:

- when the user taps an APNs notification, treat that as acknowledgment of the durable notification row identified by `data.notificationId`
- open `data.url` if present
- call `POST /api/v1/notifications/:notificationId/read` or the equivalent SDK method to mark the notification-center item read
- do not mark the conversation thread read from the push-tap handler itself
- let the conversation screen apply the normal read-boundary logic after it has loaded the persisted visible tail

What the iOS app must keep in sync:

- if APNs issues a new device token, re-register it with the same `deviceId`
- if the user signs out, call `POST /api/v1/notifications/push/endpoints/unregister`

with:

```json
{
	"provider": "apns",
	"deviceId": "ios-installation-id"
}
```

On the backend, the APNs provider uses `address` as the device token and sends an APNs alert payload using the configured team id, key id, bundle id, and signing key.

## WinUI / Windows Push Flow

For a WinUI app using the Windows App SDK push system, the client-side flow is:

1. Configure Azure AD app registration and secret.
2. If the app is packaged, map the app's Package Family Name to the Azure AppId as required by Microsoft.
3. Register push handlers before `PushNotificationManager.Register()`.
4. Call `PushNotificationManager.Register()` on startup.
5. Request a fresh WNS channel URI on each app launch.
6. POST that channel URI to `POST /api/v1/notifications/push/endpoints`.

The backend supports two WinUI registration styles.

Toast-oriented Windows registration:

```json
{
	"provider": "windows_push",
	"deviceType": "desktop",
	"deviceId": "winui-main-laptop",
	"address": "https://dm3p.notify.windows.com/?token=...",
	"subscription": {
		"channelUri": "https://dm3p.notify.windows.com/?token=...",
		"notificationType": "toast"
	},
	"userAgent": "gaia-winui/1.0",
	"metadata": {
		"platform": "winui",
		"os": "windows",
		"appVersion": "1.0.0",
		"packageFamilyName": "Contoso.Gaia_1234567890abc",
		"azureAppId": "00000000-0000-0000-0000-000000000000"
	}
}
```

Example WinUI C# registration flow:

```csharp
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

public sealed class PushEndpointRegistration
{
	public string Provider { get; set; } = "windows_push";
	public string DeviceType { get; set; } = "desktop";
	public string DeviceId { get; set; } = string.Empty;
	public string Address { get; set; } = string.Empty;
	public object Subscription { get; set; } = default!;
	public string UserAgent { get; set; } = "gaia-winui/1.0";
	public object Metadata { get; set; } = default!;
}

public static async Task RegisterWindowsPushEndpointAsync(
	HttpClient httpClient,
	string authToken,
	string deviceId,
	Uri channelUri,
	string notificationType,
	string packageFamilyName,
	string azureAppId,
	string appVersion)
{
	var payload = new PushEndpointRegistration
	{
		DeviceId = deviceId,
		Address = channelUri.ToString(),
		Subscription = new
		{
			channelUri = channelUri.ToString(),
			notificationType = notificationType
		},
		Metadata = new
		{
			platform = "winui",
			os = "windows",
			appVersion,
			packageFamilyName,
			azureAppId
		}
	};

	using var request = new HttpRequestMessage(HttpMethod.Post, "https://your-backend.example.com/api/v1/notifications/push/endpoints");
	request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", authToken);
	request.Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");

	using var response = await httpClient.SendAsync(request);
	response.EnsureSuccessStatusCode();
}
```

In the WinUI app, call that after you have:

1. called `PushNotificationManager.Register()`
2. requested a fresh channel URI with `CreateChannelAsync(...)`
3. chosen whether this installation should receive `toast` or `raw` push delivery

Click or activation handling convention for WinUI:

- when the user clicks a WNS toast or the app resumes from a raw push activation carrying a GAIA notification deep link, treat that as acknowledgment of the durable notification row identified by `data.notificationId`
- navigate to `data.url` if present
- call `POST /api/v1/notifications/:notificationId/read` or the equivalent SDK method to mark the notification-center item read
- do not mark the conversation thread read from the toast-click or activation handler itself
- let the conversation page mark the thread read only after the persisted visible tail is loaded and the normal conversation read rules apply

Raw-oriented Windows registration:

```json
{
	"provider": "windows_push",
	"deviceType": "desktop",
	"deviceId": "winui-main-laptop-bg",
	"address": "https://dm3p.notify.windows.com/?token=...",
	"subscription": {
		"channelUri": "https://dm3p.notify.windows.com/?token=...",
		"notificationType": "raw"
	},
	"userAgent": "gaia-winui/1.0",
	"metadata": {
		"platform": "winui",
		"os": "windows",
		"appVersion": "1.0.0",
		"packageFamilyName": "Contoso.Gaia_1234567890abc",
		"azureAppId": "00000000-0000-0000-0000-000000000000"
	}
}
```

What the WinUI app must keep in sync:

- request a fresh channel URI every launch instead of caching one indefinitely
- if the returned URI changes, upsert it with the same `deviceId`
- if the user signs out or disables desktop push, unregister by device

with:

```json
{
	"provider": "windows_push",
	"deviceId": "winui-main-laptop"
}
```

## Delivery Shape By Provider

All providers start from the same durable notification row and the same resolved category preference gate. After that, the backend translates the notification into a provider-specific transport shape.

Shared logical payload fields are:

- `title`
- `body`
- `data.notificationId`
- `data.notificationType`
- `data.url`

Cross-client click convention:

- push click or tap acknowledges the durable notification item, not the conversation unread state
- first-party clients should use `data.notificationId` to mark the notification row read when the user explicitly opens the push
- first-party clients should use `data.url` only as a navigation target
- conversation unread state remains owned by conversation summary projection and the chat screen read-boundary rules
- opening a push-targeted conversation should not by itself bypass the normal conversation mark-read flow

Browser web push delivery:

- transport target: browser `PushSubscription.endpoint`
- backend uses the stored web push subscription JSON in `subscription`
- service worker receives a JSON payload shaped like:

```json
{
	"title": "Task completed",
	"body": "The scheduled task completed successfully.",
	"icon": "/gaia-app-icon-192.png",
	"badge": "/favicon.png",
	"data": {
		"notificationId": "notification-123",
		"notificationType": "scheduled_task.completed",
		"url": "/conversations/... or another deep link"
	}
}
```

APNs delivery:

- transport target: APNs device token from `address`
- backend sends an APNs alert request with:

```json
{
	"aps": {
		"alert": {
			"title": "Task completed",
			"body": "The scheduled task completed successfully."
		},
		"sound": "default"
	},
	"data": {
		"notificationId": "notification-123",
		"notificationType": "scheduled_task.completed",
		"url": "/..."
	}
}
```

Windows WNS delivery:

- transport target: WNS channel URI from `address` or `subscription.channelUri`
- if `notificationType = toast`, backend sends `wns/toast` XML
- if `notificationType = raw`, backend sends a JSON string payload as `wns/raw`

## What Each Client Needs To Do

Browser web push client:

- call `GET /api/v1/notifications/push/config`
- register the service worker
- create the browser subscription
- POST the registration payload
- optionally call unregister-by-device when push is disabled

Native iOS APNs client:

- ask iOS for authorization
- register with APNs and receive the device token
- POST the token registration payload
- re-upsert whenever the token changes
- unregister by device on sign-out if desired
- when the user taps a push, mark `data.notificationId` read but leave conversation read-state convergence to the conversation screen

Native WinUI client:

- configure Windows App SDK push prerequisites on the app side
- register handlers and call `PushNotificationManager.Register()`
- request a fresh channel URI on each launch
- POST the Windows registration payload
- re-upsert whenever the channel URI changes
- unregister by device on sign-out if desired
- when the user clicks a toast or resumes from push activation, mark `data.notificationId` read but leave conversation read-state convergence to the conversation screen

Android or other future native providers should fan out from the same durable notification event model and honor the same persisted per-category preferences.

## `windows_push` Provider

GAIA provides a native Windows desktop push provider for WinUI apps:

- provider id: `windows_push`
- device type: usually `desktop`
- transport: WNS / Windows App SDK push channel URI

The backend uses the Azure Active Directory flow required by Windows App SDK push notifications:

- `notifications.push.windows.tenantId`
- `notifications.push.windows.clientId`
- `notifications.push.windows.clientSecret`

The backend exchanges those credentials for a WNS access token through Microsoft Entra ID and then sends either:

- `wns/toast` XML for cloud-sourced app notifications
- `wns/raw` payloads for app-defined background processing

WinUI clients still need their own app-side setup:

- Azure AD app registration
- Package Family Name mapping to the Azure AppId for packaged apps
- `PushNotificationManager.Register()` on startup
- a fresh WNS channel URI requested on each launch and sent to GAIA for endpoint upsert

Example registered endpoint shape:

```json
{
	"provider": "windows_push",
	"deviceType": "desktop",
	"deviceId": "winui-main-laptop",
	"address": "https://notify.windows.com/?token=...",
	"subscription": {
		"channelUri": "https://notify.windows.com/?token=...",
		"platform": "winui",
		"appVersion": "1.0.0",
		"packageSid": "ms-app://..."
	},
	"metadata": {
		"os": "windows",
		"capability": "push_and_toast"
	}
}
```

In practice the WinUI client should send one of these two endpoint variants depending on how it wants GAIA to deliver the push:

Toast-oriented Windows endpoint:

```json
{
	"provider": "windows_push",
	"deviceType": "desktop",
	"deviceId": "winui-main-laptop",
	"address": "https://dm3p.notify.windows.com/?token=...",
	"subscription": {
		"channelUri": "https://dm3p.notify.windows.com/?token=...",
		"notificationType": "toast"
	},
	"metadata": {
		"platform": "winui",
		"os": "windows",
		"appVersion": "1.0.0",
		"packageFamilyName": "Contoso.Gaia_1234567890abc",
		"azureAppId": "00000000-0000-0000-0000-000000000000"
	}
}
```

Raw-oriented Windows endpoint:

```json
{
	"provider": "windows_push",
	"deviceType": "desktop",
	"deviceId": "winui-main-laptop-bg",
	"address": "https://dm3p.notify.windows.com/?token=...",
	"subscription": {
		"channelUri": "https://dm3p.notify.windows.com/?token=...",
		"notificationType": "raw"
	},
	"metadata": {
		"platform": "winui",
		"os": "windows",
		"appVersion": "1.0.0",
		"packageFamilyName": "Contoso.Gaia_1234567890abc",
		"azureAppId": "00000000-0000-0000-0000-000000000000",
		"notes": "Client handles foreground or background processing from raw payloads"
	}
}
```

For GAIA itself, the required fields are:

- `provider = windows_push`
- `deviceType = desktop`
- `deviceId`
- `address` or `subscription.channelUri` with the WNS channel URI

Recommended additional metadata for operations and troubleshooting:

- `platform = winui`
- `appVersion`
- `packageFamilyName`
- `azureAppId`
- optional `notificationType = toast | raw` in `subscription` or `metadata`
- optional `metadata.insightNotificationType = raw` on clients with `metadata.platform = winui` that can process raw Insights pushes

For `insight.available` only, a WinUI endpoint advertising this capability receives a raw push even when its general notification type is `toast`. Both the live event and the raw push refer to the same notification ID. The app checks the current account, permissions and evidence before displaying an alert, then suppresses a second presentation of the same ID. Refresh the endpoint metadata when upgrading an existing channel. Older endpoints and all other notifications keep their original delivery policy.

Delivery flow mirrors the other providers:

1. durable notification row is created
2. notification preference category is resolved
3. push preference gate is checked
4. active endpoints are loaded for the user
5. endpoints with `provider = windows_push` are dispatched to the Windows provider adapter

The Windows provider validates that the registered channel targets `notify.windows.com`, caches the Azure AD access token, sends the notification to WNS, maps `404` and `410` to permanent endpoint failure, and treats throttling or transient WNS errors as temporary failures.

Payload strategy should stay consistent with the existing push model:

- title
- body
- app-specific deep link or route
- notification id and type for reconciliation

WinUI local toast and WinUI remote push stay separate conceptually:

- local toast is a client concern when the app is already running and can decide to notify locally
- remote push is a backend concern when GAIA needs out-of-app delivery through WNS

That separation keeps the backend focused on durable-notification fanout while still letting the native client decide how to surface foreground UI.

That means the long-term order of operations remains:

1. write durable notification state
2. emit `notification.created`
3. optionally deliver foreground toast
4. optionally deliver out-of-app push

This keeps notification history authoritative while allowing channel-specific delivery policies to evolve independently.
