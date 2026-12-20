# GAIA Framework - Frontend

This package is the React frontend for the GAIA Framework backend. Follow the
[local setup guide](../../docs/docs/getting-started/setup.md) to start both services.

For the first owner, public Vite settings, sign-in buttons, and provider callback URLs, see [First sign-in and login methods](../../docs/docs/getting-started/first-sign-in.md).

## Runtime Chat Behavior

The frontend uses the durable runs API for active chat execution.

### Interactive answers (local preview)

Set `GAIA_A2UI_PREVIEW=true` on the backend and every Runs worker.
The stock configuration uses this flag for `tools.capabilities.interactiveAnswers.enabled`.
A deployment may explicitly set this capability to false to disable it. In React,
choose a chat model with function calling. Under **Settings → Tools →
Interactive answers**, choose when the model can use controls and charts.

| Mode | Behavior |
| --- | --- |
| Off (default) | New replies use standard chat. Existing interactive answers remain available. |
| On request | Press **Interactive** in the message box for one reply. The button resets when the Run starts. If the send fails before then, the draft keeps your selection. |
| Automatic | The model can choose an interactive layout when it helps. Simple questions and code generally stay in Markdown. |

This setting applies to your account and backend in this browser. Other tabs
pick up changes automatically. **Enable All** leaves it unchanged. **Disable
All** turns it off. Interactive answers may require an extra model turn.

Try “Chart my week in hours (coding 16, design 10, meetings 7, testing 5)
and give me three focus habits I can check off.” In **On request** mode,
select **Interactive** before sending. The model can still reply in plain text.

- **Selection.** GAIA offers `present_ui` in personal chat when the server,
  model and user allow it. Assistants, voice sessions, Watchers and delegated
  agents cannot inherit this permission. Tools marked
  `requiresExplicitSelection` are excluded from default tool sets.
- **Composition.** Models choose GAIA components, nest them in rows, columns,
  grids, cards, tabs and accordions, and reference other controls by id. A
  nightly rate slider with value `120|60|250|10` starts at 120, runs from 60
  to 250 and steps by 10. Set a metric or pie slice to `=4*{rate}` for four
  nights. A second metric can subtract that total from the budget. GAIA
  supports references, decimal numbers, parentheses and basic arithmetic.
  An invalid calculation shows a dash. No JavaScript interpreter is involved.
- **Delivery.** Each completed `present_ui` result travels through normal
  tool events and history. A version 2 answer allows 48 nodes, six levels,
  16 items per node, 130 total items and 24 KiB. Consecutive independent
  results with the same title and disjoint ids can extend the same surface
  within these bounds. A section can be used as soon as its call completes.
  Incomplete tool argument fragments are never rendered. Each additional
  call can add latency and model tokens. Older version 1 answers still work.
- **Rendering.** React validates the sanitized result, maps it to a local
  [A2UI catalog](https://a2ui.org/guides/defining-a-catalog/) and binds
  components to the answer's data model. Only GAIA supplies protocol
  operations, paths and event handlers. Redacted or truncated results stay
  unavailable. **Text view** shows the data even if the renderer fails.
- **Saved choices.** A signed-in owner can resume sliders, option selections,
  checkboxes and checklist progress in a saved chat on another device.
  GAIA stores validated numeric values, indexes and bits separately from the
  message, scoped by account, conversation, message and tool call. A revision
  check protects concurrent updates. **Load latest** resolves a conflict.
  **Reset choices** clears saved selections. Text, dates, table filters, chart
  highlights and quiz answers stay in the current view. Choices are never
  silently added to the model context. Replies can offer an editable follow-up.
  Review it, add it to an empty composer and send it yourself. The normal
  tool selection, authorization and approval flow applies.
- **Revisions.** Ask “Make that trip seven days and add Kyoto.” The model
  can set `revises` to `previous` and provide a complete replacement. The
  client links the preceding loaded answer in this chat and preserves
  compatible controls using stable IDs and option labels. Old versions stay
  readable. Changed defaults and incompatible ranges can reset a control.
  To include a private preference in the prompt, state it explicitly.
- **Account access.** Open a panel to read your tasks, workflows, devices,
  pending chat approvals or media. Visible status panels refresh once a
  minute until hidden, paginated or interrupted by a failure. The model
  does not receive those results. Choose media from the authenticated
  library. Approval links open the usual chat review. `create_tasks`
  suggestions need a date, time and confirmation per one-time message
  reminder. They cannot schedule autonomous runs.
- **Portability.** The provider-neutral graph lives in the existing tool
  result. React maps it to A2UI v1.0 locally. The Android, Windows and
  Apple apps render the same graph with native controls. See the
  [interactive answers guide](../../docs/docs/guides/interactive-answers.md)
  for setup, the trip planner example and cross-device behavior.
- **Validation boundary.** Both result versions have structural and size
  checks before schema validation. Each assistant message can render up to four
  completed interactive tool results with a combined limit of 64 sections or
  nodes, 160 items and 32 KiB of validated UTF-8 JSON. The client counts calls
  before joining adjacent results. The first excess result and all later
  interactive results in that message are replaced by one notice. Normal text,
  media and approval requests remain visible. The next message starts fresh.
  The A2UI SDK requires Zod 3.25.76, which
  is still flagged by [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).
  Keep these guards on history and live results. Only bounded GAIA-built
  messages enter the strict A2UI processor. Recheck upstream compatibility
  before upgrading the peer dependency.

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
