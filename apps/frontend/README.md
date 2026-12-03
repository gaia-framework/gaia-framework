# GAIA Framework - Frontend

This package is the React frontend for the GAIA Framework backend. Follow the
[local setup guide](../../docs/docs/getting-started/setup.md) to start both services.

For the first owner, public Vite settings, sign-in buttons, and provider callback URLs, see [First sign-in and login methods](../../docs/docs/getting-started/first-sign-in.md).

## Runtime Chat Behavior

The frontend uses the durable runs API for active chat execution.

### Transport strategy

- The frontend creates a run with `POST /runs` and includes `conversationId` in the request body.
- It then connects to `GET /runs/:runId/events` over SSE for live updates.
- SSE is the preferred transport for interactive UX.
- Polling is only a resilience fallback, not the primary delivery model.

### SSE first, polling only as fallback

`RunChatService` uses the following client-side strategy:

1. create the run
2. stream run events over SSE
3. if SSE disconnects unexpectedly, retry SSE with replay using the last seen sequence
4. only after repeated SSE recovery failure, poll run status until the run reaches a terminal state
5. when the run completes, fetch the canonical final result from `GET /runs/:runId/result`

This means:

- the UI gets low-latency streamed deltas when SSE is healthy
- transient disconnects do not force an immediate downgrade to polling
- long-running runs are still allowed to finish even if live streaming becomes unavailable
- the client does not impose a default hard timeout on polling fallback unless a caller explicitly asks for one

### Streaming toggle behavior

The frontend setting labeled around model streaming controls provider-level streaming behavior, not whether the frontend uses SSE.

- frontend transport: always runs + backend SSE for active chat flows
- provider streaming: controlled by `providerStreamingEnabled`

Disabling provider streaming means the backend may call the model in non-streaming mode, while the frontend still consumes durable run events.

### Assistant conversations

When a user chats inside a conversation associated with an assistant:

- the frontend still creates runs against the conversation
- the backend resolves assistant-aware defaults from the conversation context
- the conversation remains the durable thread and memory boundary
- the run remains the durable execution record for each message

This keeps interactive chat, assistant chat, reconnection, replay, and final-result handling aligned under the same run-based model.

## Conversation Unread And Read Flow

The frontend treats conversation activity and conversation read state as separate pieces of state.

Conversation activity is responsible for:

- sidebar ordering
- last activity timestamps
- last activity type
- latest persisted message sequence known for that conversation

Conversation read state is responsible for:

- `lastReadMessageSequence`
- `hasUnread`
- deciding whether the unread dot should be shown

### What updates activity

The frontend updates conversation activity when:

- the user sends a message
- a persisted assistant reply completes
- a recovered run resolves to a persisted assistant reply
- voice chat or other frontend surfaces finalize a persisted assistant reply

Those paths should update `lastActivityAt`, `lastActivityType`, and `latestMessageSequence` when known.

Those paths should not directly call mark-read.

### What calls mark-read

The intended browser-client design is that the active chat page is the explicit read boundary.

That page should call mark-read only when all of the following are true:

1. the conversation is active
2. the client knows the persisted visible tail for that conversation, either from already-loaded messages or a fetch
3. the conversation currently has `hasUnread === true`
4. the client can compute the highest visible persisted message sequence

When those conditions hold, the frontend should send `POST /conversations/:conversationId/read` with that highest visible persisted sequence.

### What should not call mark-read

To avoid duplicate requests and incorrect unread clearing, the following paths should not independently call mark-read:

- input send handlers
- run completion callbacks
- run recovery callbacks
- sidebar helpers
- transport-level delivery handlers

Those surfaces should only report activity and known persisted sequence updates.

### Why the flow is structured this way

This design avoids three common unread bugs in frontend clients:

1. background conversations losing their unread dot just because activity arrived while another thread was open
2. duplicate `/read` requests from multiple completion and recovery paths racing against each other
3. refresh showing inconsistent unread state because the client mixed local optimistic activity with actual read ownership

### Backend guarantees the frontend can rely on

The unread API contract the frontend can rely on is:

- `latestMessageSequence` is the latest persisted durable message sequence for the conversation
- `lastReadMessageSequence` is normalized so it never exceeds `latestMessageSequence` in conversation DTO responses
- `hasUnread` is computed from durable persisted history, not from streaming delivery order
- explicit mark-read requests are clamped server-side so an oversized `readThroughSequence` cannot over-advance unread state

### Practical example

If conversation A is still generating while the user is looking at conversation B:

1. conversation A receives a persisted assistant reply
2. the frontend updates activity for conversation A and shows the unread dot in the sidebar
3. no mark-read request is sent yet because conversation A is not active
4. if the page refreshes before the user opens conversation A, conversation A should still come back unread from the backend
5. only when the user opens conversation A and the persisted visible tail is known should the frontend send mark-read and clear the dot

## Conversation List Realtime Updates

The frontend keeps a user-scoped SSE subscription open at `GET /users/me/events` while the browser session is authenticated.

That stream now carries backend-authored conversation summary projections, not just vague invalidation reasons.

- the backend emits user-scoped conversation metadata events when a conversation is created, updated, deleted, receives visible message activity, or has read state advanced
- `conversation.metadata.updated` includes a summary projection with `latestMessageSequence`, `lastReadMessageSequence`, `hasUnread`, `lastActivityAt`, `lastActivityType`, and related summary fields for that user
- projection payloads also include `summaryVersion`, a backend-authored per-user summary version that helps clients ignore stale summary updates after reconnects or races
- `clientMutationId` is request-correlation metadata, not durable conversation state; the frontend sends it as the `Client-Mutation-Id` header on create so a later SSE echo can be recognized as the local tab's own mutation
- the frontend applies those projection payloads directly to local summary state instead of refetching `GET /conversations` for normal activity
- if the SSE connection drops, completes, or delivers a legacy or partial event payload, the frontend falls back to the authoritative `GET /conversations` API

This means the sidebar can react to scheduled-task output and other async backend-originated conversation changes without relying on a manual page refresh, while still keeping HTTP conversation reads authoritative for recovery and thread hydration.

For self-authored user messages, the backend also coalesces the sender's implicit read advancement into the published activity projection so the active thread does not need an extra explicit `/read` just because the user's own message was persisted.

## Authentication and Session Behavior

The frontend supports a hybrid browser auth model.

- the backend sets `HttpOnly` auth cookies on the API domain when cookie-based sessions are available
- the frontend also stores the access token locally as a compatibility and recovery fallback
- after login or auth callback, the frontend validates the signed-in user and probes whether the cookie-backed session is already usable
- if the cookie session is available, the frontend prefers cookie session mode for browser requests
- if cookies are unavailable, the frontend continues to work with bearer-token auth

In practice, this means the browser client can use secure API cookies when the deployment supports them, while still preserving a working fallback path for flows where cookies are not yet available or cannot be used.

## Running the Frontend

### Locally without Docker

1. Add `.env` file in `apps/frontend` following the `.env.example` file
2. Open a new terminal to the root of the repo
3. Run `yarn install`
2. Run `yarn build:frontend`
3. Run `yarn start:frontend`

### Locally with Docker

1. Add `.env` file in `apps/frontend` following the `.env.example` file
   
    **Note:** The `SERVER_NAME` and `API_URL` environment variables are required for Docker-based runs.  
    See the [Nginx Configuration](#nginx-configuration) section below for details.

2. Build the image:

    ```bash
    docker build -t gaiaframework-frontend -f apps/frontend/Dockerfile .
    ```

3. Run the built image:

    ```bash
    docker run -p 3000:80 --env-file apps/frontend/.env gaiaframework-frontend
    ```

> **The container will not start unless both `SERVER_NAME` and `API_URL` are set.**  
> See the [Nginx Configuration](#nginx-configuration) section below for more details.

## Nginx Configuration

The Nginx configuration for this frontend is generated from a template at container startup using environment variables.  
You must provide the following environment variables:

- `SERVER_NAME`: The domain name for your frontend instance (e.g., `chat.example.com`).
- `API_URL`: The backend origin used by the API proxy (e.g., `https://api.example.com`, without a trailing slash). This preserves the incoming `/api/...` request path.

For the repository's Compose setup, set these variables in `apps/frontend/.env`,
which the frontend service loads through `env_file`. The root Compose `.env` is
used for interpolation; its values are not automatically passed into the
container. With `docker run`, pass `--env-file apps/frontend/.env` as shown above,
or supply the variables explicitly with `--env`.
