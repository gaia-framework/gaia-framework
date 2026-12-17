---
title: Realtime Timeline
---

# Realtime Timeline

GAIA realtime is a backend-owned timeline layer above provider-native realtime APIs. Providers such as OpenAI, Azure OpenAI, and xAI can emit different item IDs, function-call timings, text event names, and hidden tool-output items. Clients should not reconstruct transcript ownership from those provider facts. The backend normalizes them into stable conversation entries.

## Models

[GPT-Live](./live.md) uses a separate continuous-audio runtime and GAIA voice v1 over `/live`.
The model catalog selects the route explicitly; this Realtime timeline and its existing defaults remain
available. See the [qualification checklist](../using-gaia/live/live-voice-operations.md#qualification-checklist) before enabling Live admissions.

Realtime providers publish structured model metadata separately from GAIA's general model catalog.
For OpenAI and Azure OpenAI conversational sessions, GAIA supports only `gpt-realtime-2.1`,
which is also the default. For an OpenAI GPT-Live call, select `openai:gpt-live-1.1` from the voice catalog.

Retired Realtime model IDs are rejected before connecting. Update saved model selections to
`gpt-realtime-2.1`. This is GAIA's supported model set.

### Azure Realtime

Set `AZURE_REALTIME_WSS_ENDPOINT` to the HTTPS or WSS Azure OpenAI resource root and
`AZURE_REALTIME_WSS_ENDPOINT_KEY` to the key for **that same resource**. The previous
`/openai/realtime` endpoint and the current `/openai/v1/realtime` endpoint are both accepted.
Omit the query string. For a custom deployment name, set `AZURE_REALTIME_DEPLOYMENT`
or `ai.llm.providers.azure.endpoints.realtimeWss.deployment`. The default is `gpt-realtime-2.1`.
Only the server needs the deployment name. Clients select `azure:gpt-realtime-2.1`.

GAIA connects using [Azure's Realtime v1 WebSocket API](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/realtime-audio-websockets)
and authenticates with the `api-key` header. GAIA checks the backing model before sharing
instructions or tools and waits for `session.updated` before replaying history or signaling readiness.

If Azure returns `OperationNotSupported`, verify the resource, deployment name, underlying
model and deployment status together. A valid key can belong to a different resource that
does not host this deployment. A preview API error indicates the backend still uses the old
protocol. Update the backend before retrying. [Azure GPT-Live](../using-gaia/live/live-voice-operations.md#azure-gpt-live-11)
has independent configuration and can use a different resource.

The conversational model is distinct from the audio transcription model. OpenAI sessions use `gpt-realtime-whisper` internally to produce live input transcripts. OpenAI translation sessions use `gpt-realtime-translate` as their session model and the same realtime transcription model for incoming audio. Ordinary request-based speech recognition remains available through `/audio/speech/stt/recognize` and its separate speech-to-text model catalog.

Azure Fast Transcription is also request-based: it processes a completed uploaded recording and is
not a live microphone transport. Removing the old stateful Azure continuous-recognition adapter does
not change Azure OpenAI Realtime, other Realtime providers, or Realtime translation.

## HTTP bootstrap authentication

The direct WebRTC bootstrap endpoints require GAIA authentication:

- `POST /api/v1/realtime/sessions` issues an ephemeral provider credential.
- `POST /api/v1/realtime` exchanges an SDP offer for an answer.

The Web, Windows, Android and iOS chat apps use GAIA's conversation sockets (`/realtime` or
`/live`). Choosing WebRTC media in a GPT-Live call still connects the client to GAIA's
media worker. The two HTTP bootstrap methods above are available to custom clients through
the SDK. A direct provider call made with them has no GAIA conversation ID or transcript.
Use a GAIA conversation socket for [opt-in learning from caller speech and Fresh chat controls](./memory.md#fresh-chats).

For example, `await client.createRealtimeWebRtcSession(stream, 'cedar')` on the browser
Realtime client selects a live audio track and sends the offer and voice as JSON. Omitting the
voice preserves the raw `application/sdp` exchange and the provider default. Close the returned
peer connection when finished. The caller owns the input stream and stops its tracks.

Use your configured API prefix if it differs from `/api/v1`. Both endpoints accept a valid GAIA
bearer session or a full API key. Browser cookie sessions also require an allowed `Origin` and the
session-bound `X-GAIA-CSRF` token; the browser SDK obtains and sends that token automatically.
Missing or invalid credentials return 401. Invalid browser CSRF/origin checks and scoped keys without
route authority return 403. Rejected calls do not invoke the provider.

Clients that previously called these endpoints anonymously must sign in or configure an API key.
`RealtimeClient.getEphemeralSessionToken()` uses POST. Provider discovery at
`GET /api/v1/realtime/providers` remains public and does not issue credentials. This change does not
alter authentication or message handling on the `/realtime` and `/live` WebSocket paths.

The ephemeral credential is intended for the authorized client; do not log or persist it. Authentication
controls access but does not impose per-user spending quotas or concurrent-call limits.

## Core Model

### Google conversational voice

New Google voice calls use **Gemini 4 Live** (`gemini-4-live`) and the **Aoede** voice by default.
In **Voice model**, you can also select **Gemini 3.8 Live** or **Gemini 3.8 Live Extended Thinking**.
GAIA offers 30 voice presets for these models.

When opening a Google call over `/realtime`, omit `model` to use the default. If your client pins
`gemini-3.1-flash-live-preview` or `gemini-2.5-flash-native-audio-preview-12-2025`, change it
to `gemini-4-live`. GAIA rejects either removed ID with `invalid_realtime_model`.

See Google's [Live model comparison](https://aistudio.google.com/docs/live-api/capabilities#model-comparison)
and [Gemini 4 Live migration guide](https://aistudio.google.com/docs/models/gemini-4-live#migrating).

For transcription or translation, use the [Speech workspace](../using-gaia/transcription.md).
In a voice conversation, GAIA maps Google's input and output transcripts to the canonical entry
events below and saves both roles as conversation messages. Input hypotheses are replaced
when revised; final text reconciles to the same row. Transcript delivery timing still
depends on Google's upstream events, rather than matching OpenAI token-for-token.
Gemini 4 Live and standard Gemini 3.8 Live finalize the assistant message at
`generationComplete`. Gemini 3.8 Live Extended Thinking can continue after a tool call,
so GAIA waits for `turnComplete` with an `IDLE` interaction status. With object storage
enabled, received 24 kHz mono PCM16 output is saved as a private WAV attachment on that message, using
the same canonical media registry and renewable delivery URLs as other message audio.
The audio player, replay, and copy actions can therefore appear while queued playback
is still finishing. Recording is bounded to 16 MiB across pending output per connection;
unfinished/interrupted generations are not archived, and archival failure does not
discard text or stop live playback. An already completed generation remains saved if
its playback is subsequently interrupted. A new Google call starts without replaying
saved conversation history.

Google documents the distinction between generation and playback completion in its
[Live API server-content reference](https://ai.google.dev/api/live#bidigeneratecontentservercontent).

The backend relays 24 kHz PCM16, text, audio transcripts, and GAIA tool results.
GAIA uses Gemini 4 Live's default `MINIMAL` reasoning mode. Both Gemini 4 Live and
standard Gemini 3.8 Live wait for the results of GAIA tools. GAIA requests `LOW`
reasoning on Gemini 3.8 Live Extended Thinking, which can continue speaking while a tool runs.

GAIA can reconnect after Google provides a resumption handle for a completed turn with
no pending tool calls. If the connection drops before that point, GAIA ends the call
to avoid replaying audio or repeating a tool action.

The realtime model is:

```text
Session -> Turn -> Entry -> TimelineItem -> ContentItem -> Message
```

- **Session**: one live realtime websocket session. Its public ID is an opaque string such as `rt:session:<uuid>`.
- **Turn**: causal work opened by user input or provider continuation. `turnId` groups related timeline work. It is not a chat row key.
- **Entry**: the client-visible transcript unit. `entryId` is the row identity clients render and update.
- **Timeline item**: provider/runtime evidence. `timelineItemId` tracks source events and hidden provider items. It is for debugging, replay, and persistence evidence, not row identity.
- **Content item**: text, intermediate text, reasoning, tool invocation, media, or audio inside an entry.
- **Message**: durable saved transcript snapshot after an entry settles. Durable `message.id` and `message.sequence` are attached to the entry after persistence.

## Client Contract

Clients render transcript UI only from GAIA canonical entry events:

| Event | Purpose |
| --- | --- |
| `conversation.entry.created` | Reserve or insert a visible row by `entryId`. |
| `conversation.entry.delta` | Append streamed text for one `contentItemId` inside one `entryId`. |
| `conversation.entry.content_item.updated` | Upsert a complete/status-bearing content item inside one `entryId`. |
| `conversation.entry.completed` | Settle the entry status/content when the backend has a completed snapshot. |
| `conversation.entry.interrupted` | Mark an entry interrupted, failed, or cancelled. |
| `conversation.message.persisted` | Attach the saved durable message to an existing `entryId`. |

Provider-native events can still be forwarded for audio playback, diagnostics, and lifecycle work, but they are not transcript rendering events.

Client rules:

1. Key rows by `entryId`.
2. Use `entryIndex` and `previousEntryId` only to place a newly created entry.
3. Upsert text by `contentItemId`.
4. Upsert tools by `toolInvocationId`, falling back to `contentItemId`.
5. Attach durable `message.id` and `message.sequence` when `conversation.message.persisted` arrives.
6. Do not order live rows by durable `message.sequence` while a realtime turn is in flight.
7. Do not infer row ownership from `turnId`, `timelineItemId`, provider item IDs, or previous provider items.

Minimal transcript reducer:

```ts
const rows = new Map<string, ChatEntry>();

function onRealtimeEvent(event: RealtimeEvent) {
  if (event.type === 'conversation.entry.created') {
    rows.set(event.entryId, {
      id: event.entryId,
      role: event.entryRole,
      status: event.entryStatus,
      content: [],
      sequence: event.entryIndex,
    });
    placeByEntryIndexOrPreviousEntry(event.entryId, event.entryIndex, event.previousEntryId);
    return;
  }

  if (event.type === 'conversation.entry.delta') {
    const row = rows.get(event.entryId);
    upsertTextDelta(row, event.contentItemId, event.contentType, event.delta);
    return;
  }

  if (event.type === 'conversation.entry.content_item.updated') {
    const row = rows.get(event.entryId);
    upsertContentItem(row, event.contentItemId, event.contentItem);
    return;
  }

  if (event.type === 'conversation.entry.completed') {
    const row = rows.get(event.entryId);
    row.status = 'completed';
    row.content = event.content;
    return;
  }

  if (event.type === 'conversation.message.persisted') {
    const row = rows.get(event.entryId);
    row.messageId = event.message.id;
    row.messageSequence = event.message.sequence;
  }
}
```

`entry` is intentionally not named `message`, `item`, or `turn`: a message is durable history, an item is provider/runtime evidence, and a turn can produce multiple visible entries.

## Canonical Events

### `conversation.entry.created`

```json
{
  "type": "conversation.entry.created",
  "sessionId": "rt:session:...",
  "conversationId": "conversation-1",
  "turnId": "rt:turn:...",
  "entryId": "rt:entry:...",
  "entryRole": "assistant",
  "entryStatus": "open",
  "entryIndex": 2,
  "previousEntryId": "rt:entry:...",
  "firstTimelineItemId": "rt:item:..."
}
```

### `conversation.entry.delta`

```json
{
  "type": "conversation.entry.delta",
  "sessionId": "rt:session:...",
  "turnId": "rt:turn:...",
  "entryId": "rt:entry:...",
  "entryRole": "assistant",
  "entryStatus": "open",
  "timelineItemId": "rt:item:...",
  "contentItemId": "rt:content:text:...",
  "contentType": "text",
  "delta": "hello",
  "receivedSequence": 12
}
```

### `conversation.entry.content_item.updated`

```json
{
  "type": "conversation.entry.content_item.updated",
  "sessionId": "rt:session:...",
  "turnId": "rt:turn:...",
  "entryId": "rt:entry:...",
  "entryRole": "assistant",
  "entryStatus": "open",
  "timelineItemId": "rt:item:...",
  "contentItemId": "rt:content:tool_invocation:...",
  "contentItem": {
    "type": "tool_invocation",
    "toolInvocationId": "rt:tool_invocation:...",
    "functionName": "approval_required_calculator",
    "status": "requires_approval"
  },
  "receivedSequence": 13
}
```

### `conversation.entry.completed`

```json
{
  "type": "conversation.entry.completed",
  "sessionId": "rt:session:...",
  "turnId": "rt:turn:...",
  "entryId": "rt:entry:...",
  "entryStatus": "completed",
  "content": [{ "type": "text", "text": "Done." }],
  "lastTimelineItemId": "rt:item:..."
}
```

### `conversation.message.persisted`

```json
{
  "type": "conversation.message.persisted",
  "sessionId": "rt:session:...",
  "turnId": "rt:turn:...",
  "entryId": "rt:entry:...",
  "message": {
    "id": "message-1",
    "sequence": 7,
    "role": "assistant",
    "realtime": {
      "source": {
        "sessionId": "rt:session:...",
        "turnId": "rt:turn:...",
        "entryId": "rt:entry:...",
        "timelineItemId": "rt:item:...",
        "contentItemId": "rt:content:text:..."
      }
    }
  }
}
```

## Provider Responsibilities

Provider adapters own provider-specific protocol details:

- OpenAI and Azure event names and provider-mediated approval decision tools.
- xAI beta text event names and direct `function_call_output` approval continuation.
- Provider item IDs, previous provider item IDs, response IDs, output indexes, function-call argument events, and audio deltas.
- Playback-gated continuation where a provider requires it to avoid overlapping audio.

The provider adapter normalizes those facts into backend timeline updates. Hidden provider cues and function outputs may become timeline items with `entryId: null`; they must never create visible transcript entries.

## Tool Approval Rules

These rules describe the existing `/realtime` adapters. GPT-Live uses `/live` and the
[Run-based manual and spoken approval flow](live.md#manual-and-spoken-approvals), whose speech
intent is validated by GAIA before an internal Run service call.

- The original approval prompt text and approval card are one assistant entry.
- UI approval updates the existing tool content item and does not create a user entry.
- For Google calls, review the tool and its arguments in the **Voice Call** dialog or in the
  conversation when using the inline call header. Select **Approve** to execute the displayed
  request, or **Reject** to decline it. The decision applies to that request in the active call.
  A spoken “yes” leaves the request pending until you choose a button.
- xAI direct UI approval sends the original gated `function_call_output` as hidden provider state. The final result is a new assistant entry in the same `turnId`.
- OpenAI/Azure provider-mediated approval keeps the hidden provider cue and decision tool behavior inside the adapter.
- On providers that accept spoken approval, the caller’s response appears as a user entry. GAIA
  updates the existing approval card using the approval request and tool invocation IDs.

## Persistence

Realtime message persistence is idempotent by entry:

```text
conversationId + realtimeEntryId
```

`messages.realtime.source` stores `sessionId`, `turnId`, `entryId`, `timelineItemId`, and `contentItemId`. `timelineItemId` remains source evidence; `entryId` is the durable transcript identity.

Realtime tables model the same hierarchy:

- `realtime_sessions`
- `realtime_turns`
- `realtime_entries`
- `realtime_timeline_items`
- `realtime_provider_events`

Provider events may be retained for diagnostics, but client projection comes from entries.

## Latency

Canonical entry events are emitted synchronously from in-memory coordinator state. Durable realtime table writes and message persistence must not block raw audio streaming or live transcript deltas. Raw provider audio events can be forwarded immediately for playback while the transcript UI uses `conversation.entry.*`.
