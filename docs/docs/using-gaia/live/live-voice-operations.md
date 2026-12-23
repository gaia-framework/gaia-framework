---
sidebar_position: 4
---

# Live operations and troubleshooting

Use the [Live guide](../../core-concepts/live.md) for configuration, behavior and client contracts,
[consumer setup](live-consumers.md) for application code, and [hosting](live-hosting.md) for process,
storage, container and Helm choices. Live is disabled by default. Current intake, request context
and task coordination apply together when it is enabled; there are no rollout-policy switches.

## Checking previous work during a call

The default live instructions treat “continue” after an interruption as a request to finish the interrupted answer. For an earlier chat, the assistant can use an available history tool or delegate the lookup. If two topics fit, the assistant should ask which one. If the route has no lookup, supply the missing context. A Fresh call stays within the current chat and call. [Choosing an earlier topic](../conversation-recall.mdx#continuing-an-earlier-chat) gives no permission to perform an action.

To recover a question outside the visible transcript, request `GET /voice/sessions` with `conversationId` and `pendingOnly=true`. This selects sessions with a delegation in `awaiting_clarification` or `needs_attention`. Follow the session cursor and read each matching session's `pendingRequests`. The web app also refreshes questions already on screen so a response on another device can clear them.

Offer [work lookup](../../core-concepts/work-lookup.md) through the normal function catalog in an
eligible private chat. GPT-Live client and hosted Responses delegations can request `find_work`
after a new connection. Realtime uses its existing tool and approval support. A new session
can query the same destination. It cannot inherit a previous call's authority.

An optional Personal Activity offer uses the Insights delivery checks. Enable voice offers,
spoken briefings and assignment alerts. Check the interruption limit, quiet hours, current
source permissions and existing Insights offers before diagnosing a missing invitation.
Fresh calls are ineligible. The invitation is generic. Accept within 60 seconds in the same
call and conversation. GAIA verifies the owner, offer, call and assignment revisions again.
A declined, consumed or stale offer yields no private readout. After acceptance the response
can contain private `briefing` text with `announcement: null`. Speak that text only through
the authorized client playback path. A spoken answer does not authorize a change.

For verification, check returned audio independently of captions. A completed Run alone
does not establish that playback happened. The repository's Insights acceptance guide
includes the synthetic microphone, received audio and Fresh call checks.

### Which features travel between calls?

An assignment belongs to its owner and destination. Its identifier and status can survive
a call ending. The next provider can look up the assignment if the owner and destination
still match and the function is available. A provider session, outstanding tool request or
approval cannot be transferred this way. A caller who changes models can ask “What happened
to the release checklist?” without resuming the old voice session.

| Call path | Lookup and planning | Decisions and continuity |
| --- | --- | --- |
| GPT-Live with client delegation | The backend Run can use `find_work`, `get_briefing`, `plan_next_steps` and `use_routine`. | An admitted Run can continue after hang-up. Saving a proposal needs its own exact approval. Starting it is a separate decision. Use normal Run recovery for pending approvals. |
| GPT-Live with hosted Responses | Uses the authorized hosted function catalog. | Preserves the original provider call and Run approval correlation. Check the saved outcome before retrying a request after a disconnect. |
| OpenAI Realtime and Azure OpenAI Realtime through GAIA | An authorized socket can read status and preview work through the selected tools. | Read-only tracking controls require an in-app decision for this call. Draft and replacement operations requiring a durable Run are excluded. |
| Gemini Live through Google AI or Vertex AI | Uses the selected Google Live declarations. The backend validates original argument contracts. | Tracking requires an in-app decision. Extended Thinking can speak before a tool finishes. Wait for the final answer and check the result. |
| Grok Voice through xAI | Uses the same selected-function boundary as OpenAI Realtime. | Tracking requires an in-app decision. Acknowledge each playback continuation only after draining its audio. |
| OpenAI client secret or ephemeral direct session | The bootstrap omits owner-scoped assignment tools. | Ask again via a GAIA-managed connection or use Activity. |
| Translation or transcription only | No assignment lookup. | No assignment decisions. |

On managed Runs, `use_routine` previews a saved routine. When the owner explicitly requests
a draft with its saved defaults, `propose_routine` requires the exact title, version and
identifier plus review of the proposed arguments. A successful result saves a proposal.
It cannot start the assignment, publish a release or reuse earlier approvals. To change
values, preview the customized plan again and review it before saving. Provider sockets
exclude `propose_routine` and `propose_delegation`. Use Activity to save a plan there.

On provider sockets the accepted function names are the ones actually offered for that
connection. A guessed name cannot open a review card. An authenticated tracking decision
binds the exact owner, conversation, call and displayed arguments. It can only start,
pause, resume or stop eligible read-only tracking. Spoken consent does not substitute for
that decision. Release permissions, external changes and reviews remain in Activity.

When a status question fails, check the destination and Fresh setting first, then confirm
`delegation.mode` is enabled and `find_work` is in the selected tool catalog. A partial or
ambiguous result needs clarification. Never infer completion from an acknowledgment or
silence. Ending a provider call does not stop an already accepted assignment.

When a call fails during setup, verify the provider deployment separately. If Azure
rejects the Realtime operation as unsupported, verify the deployed model and deployment
name for the configured endpoint. For Vertex, check that
the configured Application Default Credentials can refresh and that the selected region
supports the model. Avoid logging credentials, query strings or tokens. A successful
Google AI or OpenAI session does not verify the corresponding Vertex or Azure route.

## Meta Muse Realtime Voice

Enable [Muse Realtime Voice](../../core-concepts/live.md#meta-muse-realtime-voice)
on the API and media workers together. The worker opens an outbound WebSocket to
`wss://api.meta.ai/v1/voice/realtime` and authenticates in its first frame.
Do not log that frame. The client transport can remain WebSocket or WebRTC.

Check `muse_handshake` diagnostics for startup failures and `muse_stream` for an
interrupted call. Check the key's access to both models when only hosted mode fails.
After updating the key, voice, end-of-turn delay or delegation preference, start a
new session. Muting sends silence and keeps the billable session open. End the call
to stop usage. Meta limits a session to one hour, and shorter GAIA limits still apply.

### Streaming captions

The active call emits `voice.caption.preview` events with an opaque `id`, a
`speaker` (`user` or `assistant`) and `text`. Replace that speaker's preview with
the latest snapshot. Empty text clears only the matching ID. Clear both previews
on disconnect or call replacement. A slow connection can skip intermediate updates.

Keep previews local to the active call. They are temporary, have no replay or recording
ID, and can differ from the final words. Use the ordinary conversation events for saved
text and playback. Clients that ignore previews still receive the final transcript.

## OpenAI GPT-Live 1.2

Enable `GPT_LIVE_ENABLED=true` with `OPENAI_API_KEY` on the backend and workers.
Use the same release of backend-core and its matching voice-media-runtime on every worker.
For `openai:gpt-live-1.2`, `GPT_LIVE_VIDEO_ENABLED` defaults to true. Set it to false on
all nodes for audio-only deployments. Restart after changing configuration.

H.264 streaming requires both the catalog and the connected call to advertise
`videoStreamFps`. Set `GPT_LIVE_VIDEO_STREAM_FPS` to the desired ceiling from 1 to 60
(default 30). This limits transmission, independently of local preview and model sampling.
GAIA drops late frames instead of waiting behind audio. After a loss, the stream
resumes at the next key frame. Each access unit is limited to 128 KiB.

GPT-Live 1.2 accepts H.264 video only. If the device cannot encode a compatible
stream, keep the audio call active and try a different browser or device for video.
Verify outbound WebRTC and that the provider accepts the H.264 track before rollout.
The catalog and the connected model must both allow `continuousVideo`. OpenAI 1.1,
Azure 1.1 and primary WebSocket rollback keep the camera unavailable.

Provider (Responses) can send sampled camera frames to an image-capable reasoning model.
If you want caller audio as well, use `GPT_LIVE_RESPONSES_MODEL=gpt-6.3-astra` and set
`GPT_LIVE_INCLUDE_INPUT_AUDIO=true` after reviewing the audio sharing policy.
The default is false. See [sharing and delegation](../../core-concepts/live.md#gpt-live-12-with-live-video).

## Azure GPT-Live 1.1

Deploy `gpt-live-1.1` on an Azure OpenAI resource. Set the same Live configuration on
the API and its media workers. The default deployment is empty. Adding an Azure chat
or Realtime deployment alone does not enable Live.

```yaml
ai:
  speech:
    live:
      enabled: true
      azure:
        deployment: gpt-live-1.1
```

The stock configuration reads the deployment from `AZURE_GPT_LIVE_DEPLOYMENT`, the HTTPS
resource root from `AZURE_OPENAI_ENDPOINT` (for example,
`https://example.openai.azure.com/`) and its key from `AZURE_OPENAI_ENDPOINT_KEY`.
Override `ai.speech.live.azure.endpoint` and `apiKey` together for a separate resource.
Keep keys in the server's secret store. Use the actual deployment name if it
differs from the model name.

Select **GPT-Live-1.1 (Azure)**. Clients send `azure:gpt-live-1.1` to GAIA over
`/live`. The worker creates the [Azure WebRTC session](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-webrtc)
and attaches the control channel to the same resource. The app can still use WebSocket.
No automatic switch to OpenAI or to the older Azure Realtime socket occurs on failure.
Deploy compatible media workers before enabling the new route. Primary WebSocket
rollback disables the Azure Live choice.

With object storage enabled, open **Call recordings & export** and choose **GAIA audio**
to play or download the assistant's side of an Azure call. This works with full-call recording
off. Only the separate, opt-in full-call recording includes microphone input.

Azure delivers speech on the WebRTC media track. The [Azure control channel](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live#observe-a-session-with-a-sideband-websocket)
can deliver timed captions without a timestamped copy of the audio. GAIA saves the track on its
own clock and reports `alignedAssistantRecording: false`. The message replay endpoint returns
`scope: "session"`. OpenAI GPT-Live continues to use [reflected audio](https://developers.openai.com/api/docs/guides/voice-server-controls#receive-reflected-audio)
for individual replies.

Start with client delegation. GAIA runs tasks with its configured backend models,
which may use a different provider. Hosted Responses requires a compatible
Responses deployment on the same Azure resource. Azure speaks task results through
the active call without separate transcription or synthesis deployments. Check the
saved task result for the authoritative outcome. Spoken words alone cannot confirm a write.

## Build and configuration

Use Node 24 and the normal monorepo commands:

```sh
yarn build:backend
yarn workspace @gaia-framework/backend start:proxy
```

The build includes backend-core and the native runtime in dependency order. Installed-package
consumers compile only their own application. The standard backend image is Debian Bookworm;
the separate media image is for independently managed workers, not a prerequisite for every user.

Choose app WebSocket, self-hosted LiveKit or LiveKit Cloud through normal YAML and environment
overrides. Hosting mode is independent of app transport. App WebSocket requires no LiveKit server;
the native host still connects to GPT-Live over WebRTC. GAIA does not start a LiveKit server for you.
For HTTPS clients, use a reachable secure signaling base URL; LiveKit appends `/rtc`. Verify
RTC/TURN media networking separately from HTTPS signaling.

| YAML setting | Environment mapping | Purpose |
| --- | --- | --- |
| `auth.websocketRenewal.enabled` | `AUTH_WEBSOCKET_RENEWAL_ENABLED` | Defaults to `true`. Supported clients renew GAIA credentials on the existing control socket. Set to `false` to restore authenticated reconnect for new connections. |
| `ai.speech.live.clientTransport` | `GPT_LIVE_CLIENT_TRANSPORT` | `websocket` or `webrtc` |
| `ai.speech.live.websocketFallbackEnabled` | `GPT_LIVE_WEBSOCKET_FALLBACK_ENABLED` | Explicit app-RTC fallback permission; disable while qualifying RTC |
| `voiceMedia.singleDecisionTools` | `VOICE_MEDIA_SINGLE_DECISION_TOOLS` | Select the first registered function during intent review for eligible calls. Defaults to `true`. Set to `false` to use ordinary review and tool selection for every call. |
| `voiceMedia.worker.mode` | `VOICE_MEDIA_WORKER_MODE` | `inline`, `supervised` (default) or `external` |
| `voiceMedia.worker.endpoints` | `VOICE_MEDIA_WORKER_ENDPOINTS` | Individual external worker URLs, CSV or JSON array |
| `voiceMedia.worker.sharedSecret` | `VOICE_MEDIA_WORKER_SHARED_SECRET` | Server-only secret of at least 32 characters for external mode |
| `voiceMedia.worker.maxSessions` | `VOICE_MEDIA_WORKER_MAX_SESSIONS` | Worker capacity; default ten sessions |
| `voiceMedia.livekit.connectionSource` | `VOICE_MEDIA_LIVEKIT_CONNECTION_SOURCE` | `realtimeMedia` or `explicit` |
| `voiceMedia.livekit.connection` | `GAIA_CONFIG_voiceMedia_livekit_connection` | Explicit connection object |
| `voiceMedia.primaryWebSocketRollback` | `VOICE_MEDIA_PRIMARY_WEBSOCKET_ROLLBACK` | Explicit development rollback with limited recording capabilities; default off |

[WebSocket renewal](../../core-concepts/auth.md#renewable-human-websocket-authorization) applies across Live and Realtime models. During a long call, check that the control socket receives `connection.auth.renewed` after credential refresh and retains its connection ID. Check media connectivity separately. A successful GAIA renewal does not repair a disconnected WebRTC peer.

With GPT-Live **Provider (Responses)**, the hosted planner proposes a function for a clear request, even when execution requires approval. GAIA checks the request and asks for any required approval before running the tool. A spoken permission question on its own cannot create or approve a pending action. If the caller leaves out required details, the planner asks for clarification.

The realtime model hands off the spoken request. The backend intent model reviews the transcript, Run instructions, conversation history and available function schemas. It can propose one function and its arguments, leave planning to the Run, or defer to ordinary intent review.

To keep single-decision selection available, use the same model for `voiceMedia.backendModels.intent` and `voiceMedia.backendModels.run`. If you set `intentReasoningEffort`, match it to `runReasoningEffort`. Different settings preserve separate intent and Run decisions and can increase latency. The hosted Responses planner can still use a different model.

Single-decision selection requires the same OpenAI or Azure Responses model for intent and Run execution, a text-only request, and a catalog of registered functions. The model sees every authorized function in that catalog. Selections that include provider-native tools use ordinary planning. The Run checks tool availability and records approvals and results as usual. Pending approvals, corrections to earlier work and recovered tasks use ordinary review. If a call reconnects before the first utterance and has no prior work, the first new request remains eligible for single-decision selection. Reconnecting never resubmits an earlier request. If the caption changes before the Run starts, GAIA withdraws the proposal and reviews the updated caption while the call is active. If the proposal times out, ordinary review can use the remaining review time.

If a caller corrects a result during readback and the voice model misses the handoff, GAIA can review the first new spoken turn against that completed Run. An explicit change starts a follow-up with its own tool and approval checks. A late handoff for the same accepted correction cannot repeat it. Concurrent work, ambiguous results, and a reconnected call use ordinary handoff and review.

For one pending approval, the intent model can cite the complete saved utterance and the exact offer in its response. The backend rechecks the offer, caption and call state before submitting the decision. A price condition or changed quantity still requires review.

The normal `GAIA_CONFIG_` path mapping also applies. Full-call permission and per-call recording
opt-in are separate from transport selection. Do not change active calls' configuration in place;
drain and start a new call with the intended settings.

For independent Compose workers, see `infra/compose/voice-media/compose.yaml` and its private
environment-file example. Its optional LiveKit overlay is separate from existing device/camera
media infrastructure. The standard Kubernetes installation uses the backend chart's optional media
dependency; see [one Helm installation](live-hosting.md#one-helm-installation). LiveKit remains
separately managed. Neither Helm rendering nor local Docker success qualifies Azure hosting.

## Startup and health

| Symptom | Check |
| --- | --- |
| Local media runtime unavailable | Optional package installation, platform/native dependencies and actionable startup error; local voice cannot proceed without its runtime |
| Inline startup rejects configuration | Standalone combined role and `--expose-gc`; SQLite memory must use the shared inline connection |
| Supervised child fails | Inherited config/environment, shared database paths, spool permissions and child startup error |
| External media unavailable | Matching secret, individual endpoints, TLS trust/certificate names, readiness and database schema |
| LiveKit connects but audio fails | Advertised media addresses, ICE/TURN ports, track readiness and microphone permission; signaling success alone is insufficient |
| Provider quota/authentication error | Account access, credentials and quota; resolve before explicitly reconnecting |
| Temporary network/provider failure | Bounded recovery state and current generation; do not introduce silent transport fallback |

`Voice provider error` records the public failure code, recoverability, session/epoch, startup stage
and available HTTP status without provider bodies or credentials. Quota, access and invalid
configuration failures do not trigger automatic retries; transient failures use bounded recovery.

Worker `/health/live` remains successful when full or draining. `/health/ready` returns 503 when
full or draining. `/metrics` reports capacity, sessions, event-loop delay, memory and cleanup failures.
Authenticated `POST /control/drain` stops new admissions while existing sessions finalize.
Supervised child restart is bounded; repeated failure requires intervention, not an infinite restart loop.

External calls remain pinned to an individual worker and generation. Readiness selection affects
new calls; it does not move an active session to another worker. Renewal loss retires stale ownership.
End Call stops media while accepted work and pending approvals remain recoverable.

## Latency diagnostics

Measure a single request using its session, epoch, delegation, Run and operation identities.
Do not compare unrelated captions or sum nested/overlapping spans.

Connection summaries and failure warnings use normal logging. For detailed request timings,
set the existing `logging.level` to `debug` on the participating API and media processes.
The standard configuration reads this setting from the environment.

```dotenv
LOG_LEVEL=debug
```

Check environment-specific overrides. The bundled `config.production.yaml` sets `logging.level`
to `info` explicitly, so change that setting in the deployment configuration for a debug trial.

Look for debug-level `Latency observation` logs. For browser timing, set local storage
`gaia.voiceTiming` to `true` before reloading; remove the key and reload to disable it.
For a local Vite launch, `VITE_DEBUG_VOICE_TIMING=true yarn workspace @gaia-framework/frontend start:proxy`
also enables content-free `[VoiceTiming]` console records. In PowerShell, set
`$env:VITE_DEBUG_VOICE_TIMING='true'` before running the command. Restart without that environment
variable to disable console capture. This is a frontend launch/build setting, not a server capability
or permission. Caption events include entry/revision identity for correlation with saved history.
Use an idle/drained deployment when restarting processes with diagnostic settings.
After a restart, verify that the new process emits `Latency observation` records before starting
a measured trial. A successful health check does not establish that timing capture is enabled.

| Boundary | What to measure |
| --- | --- |
| Input and delegation | Saved transcript, provider handoff and durable delegation; these are not microphone onset |
| Interpretation | Scheduling/lease wait, preparation, provider request and validation |
| Run/tool | Admission, model request/continuation, authority checks, tool invocation and durable result |
| Completion and delivery | Saved answer, terminal Run publication, delivery claim, result append and acknowledgment |
| Client output | Caption, received audio and playback progress; none alone proves physical hearing |

The Responses observer emits `model.request` spans and marks stream availability, first event,
completed tool arguments and provider completion. Streamed requests also report:

- `streamSetupMs`: request creation until the SDK returns a stream.
- `consumerStartDelayMs`: the returned stream waiting for its consumer to begin.
- `upstreamWaitMs`: waiting for upstream events, including final iterator cleanup.
- `downstreamHoldMs`: time the consumer holds each yielded event before resuming the stream.
- `observerMs`: bookkeeping and unassigned time inside iteration.

Use `observedAt` and owning-process monotonic fields for timing; the logger timestamp can lag
because diagnostic flushing is deferred.

These intervals partition one streamed request; nested tool/storage spans must not be added to them.
Setup and upstream waiting include SDK, network and scheduling time, not just provider inference.
Consumer hold includes application work and scheduling, not just CPU time. A provider may generate
buffered events while GAIA processes a previous event, so these measurements cannot recover its
hidden computation time. Non-streamed requests retain their whole-request duration.

For a repeatable comparison, keep the provider/deployment, prompt, tools, transport and hosting
mode fixed. Record speech onset/end separately from transcript receipt. Identify the first useful
result caption from the retained synthetic evidence; an acknowledgment or first audio packet is
not necessarily the answer. Compare repeated samples using their median and range, retain failed
attempts, and leave unobserved intervals unknown. The weather harness uses the selected voice Run
model for its text control, while the voice path still includes its own intake and conversation.

For approval latency, time several `SELECT 1` queries on an open PostgreSQL connection from
the API and from the Run worker. Place both close to the primary database. GAIA records consent,
claims the approved execution, and saves the result in sequence, so network latency can add seconds
even for a fast tool.
Compare the time from the consent model’s response to Run dispatch, tool completion, and submission
to voice. Measure the caller’s wait separately, from the end of the approval utterance to the start
of the reply that gives the result.

With debug logging enabled, follow the replacement Run ID through
`voice.corrected_result.review`, `voice.corrected_result.admission` and `voice.corrected_result.resume`.
Review records whether the revised arguments were available for a single pending call.
Admission reports a mismatch with the saved request, earlier work or registered tool schema.
On resume, `approved_arguments_mismatch` means the executed arguments differed from those
reviewed. `used_saved_answer` means the approved tool’s saved result supplied the answer.
The reason codes contain no spoken text, tool arguments or result bodies.

The always-on `Voice intent model` event separates provider-call elapsed time from input preparation.
`Voice intake review` separates queue, preparation and model-operation timing. Run creation and
post-message completion logs expose application work. Absent optional spans mean unavailable
measurements, not zero model time. Enabling diagnostics cannot reconstruct earlier missing timings.

To investigate a pause before the first Run model request, follow the Run ID from
`voice.run.admission` through worker startup. `run.worker.tools` measures tool preparation and
`run.worker.reserveModelRequest` measures budget reservation. Within `run.worker.context.*`,
`load` reads the continuation and approval checkpoint, `saveInitial` persists the first input,
and `countAndCompact` prepares it for the model. `confirmUnchanged` advances the saved
revision when the input and metadata still match. `savePrepared` persists changed context.
Use the first provider request event as the end of this interval. Some spans nest, so adding
every reported duration will double-count part of the wait.

Approval preparation reads the owned pending approval directly instead of rebuilding a full
Run recovery response. Exact consent is still revalidated before execution. Status-only
invocation updates retain unchanged media references; changes to arguments or results still
update references in the same transaction. Active result delivery commits terminal task
status and its delivery claim together, before submitting any result context to Live.
Run events without media references use one atomic insert; events containing media retain their
transaction and readiness checks. Event publication still waits for successful persistence.
Result delivery overlaps the result-message and session reads, then revalidates authority in
the durable delivery claim before submitting speech.

The 400-ms review settling period includes transcript persistence time only when the
completed write represents the current user-input revision. Older writes, retry delays and
ownership checks do not get bypassed. Compare database query counts and scheduling spans
separately from model/SDK waits when evaluating these optimizations.

Lease contention is identified by `Voice review lease waiting` and `Voice review lease wait completed`.
Renewal failure/loss aborts obsolete interpretation rather than permitting stale commits.
An interpretation timeout or rejected evidence is distinct from a tool failure; confirm whether a
Run was admitted before diagnosing execution.

Maintainer verification is documented in the repository guide at `packages/backend-core/test/README.md`.
Use the maintained typed suites and their explicit setup rather than standalone diagnostic campaigns.
Operational diagnostic records must exclude transcripts, audio, credentials and tool payloads.

### Investigating a Live interruption

The API and voice media worker observe connections automatically, including in supervised mode.
A WebSocket client can still have a WebRTC connection between the worker and OpenAI.

- **Info** records readiness, ownership replacement, successful peer recovery and clean closure.
- **Warn** records media loss, provider errors, worker lease problems, unexpected disconnects and
  incomplete usage. Peer warnings include the last available network measurements and their age
  in `sampleAgeMs` when available.
- **Error** records failed recovery after ownership was claimed and incomplete finalization.
- **Debug** adds individual network samples, routine state changes and detailed latency observations.

The existing OpenTelemetry configuration controls metric export independently of log verbosity.
The counters `voice_connection_events_total` and `voice_rtc_packets_total` track lifecycle events
and packet deltas. Histograms track connection readiness, brief peer recovery, round trip time,
jitter and worker scheduling delay in milliseconds. Metric labels exclude call identifiers.

Group the following observations by `sessionHash` and `epoch`. The hash is a SHA-256 digest
of the server's random session identifier. Use `observedAt` for ordering across processes
with synchronized clocks. Log flush order can differ across workers.

| Stage | How to interpret it |
| --- | --- |
| `voice.provider.rtc.state` | The OpenAI provider peer changed state. A connected state with `recovered=true` means the same peer returned after a disconnect. `elapsedMs` measures time since the preceding state observation or initialization. |
| `voice.provider.rtc.sample` | Cumulative inbound audio `packetsReceived` and `packetsLost`, audio `jitterMs`, provider-reported `remotePacketsLost` and `remoteJitterMs`, and selected candidate pair `roundTripTimeMs`. `elapsedMs` is the stats read time. Periodic samples include `timerLagMs` for worker scheduling delay. |
| `voice.provider.rtc.closed` | A provider session closure event was received. `closeRequested` indicates whether local teardown was already in progress. |
| `voice.provider.error` | A classified error with fatal and recovery flags. Unknown codes become `other`. |
| `voice.worker.lease` | The worker missed a heartbeat, authorization was denied, or the lease check failed. Compare with `socket.authorization.renewed` for client credential renewals. |
| `voice.connection.closing` and `voice.connection.closed` | The close reason, remaining session lease, age of the last WebSocket audio input, teardown duration and usage completeness. An earlier incomplete epoch can leave aggregate usage incomplete after a successful recovery. |
| `voice.connection.replaced` and `voice.connection.ready` | A successful ownership replacement and subsequent readiness. A higher epoch with the same session hash indicates a new connection for the same logical call. |
| `voice.connection.recovery_failed` | The replacement failed during startup or disconnected before reaching readiness. |

The native worker requests a sample on connection, on disconnection and every 15 seconds
until the peer stops. Sampling stops after 64 state transitions to bound repeated flapping.
Each peer has at most one request in flight. Missing fields mean unavailable
measurements. Compare counter differences only within the same epoch. A failed read, a
stalled request, a saturated diagnostic queue or a peer closing can leave gaps. No call
operation waits for these samples.

For example, `disconnected` followed by `live_media_disconnected` after the eight-second
grace period points to the provider-facing media path. A later client WebSocket close
can be a consequence of that shutdown. These observations alone cannot attribute a fault
to the provider, host or network. Compare packet trends, worker scheduling delay and
lease events before drawing conclusions.

The new observations omit audio, transcripts, addresses, provider payloads and raw session
identifiers. The broader latency trace still contains operational identifiers. Keep it
private, share only sanitized summaries and restore the normal log level after the test.

## Spoken tool results

For a lookup or calculation, a registered function can provide `voiceAnswer(value)`. It receives the stored display value of a successful invocation. Return a short, complete answer, or `undefined` when the value is missing or needs interpretation. GAIA uses it when one function answers the entire spoken request. Requests for comparisons, explanations or additional steps continue through the Run. A gated action must complete its normal approval and execution before GAIA can speak the result.

### A voice draft is still pending

A [Desk review](../../core-concepts/live.md#desk-reviews) stays pending after the
call ends. Check the signed-in owner's Desk within 24 hours. If a connected action was approved on
screen and its response was lost, [check the receipt](../../core-concepts/activity-recovery.md#recover-a-desk-action)
before making another request.

### Changes to shared resources

Set `voiceReceipt: true` on a registered tool function when its successful result can answer a single spoken request. Return a public confirmation and the revision assigned by your application when it saved the change. For example, a cart edit might return:

```ts
{ resourceId: 'pickup-cart', revision: 12, confirmation: 'Two tacos, one without cheese.' }
```

Use a stable resource ID within the conversation. Increment its revision atomically with each edit. Use `resultDisplay` if the handler returns a larger internal result. GAIA reads the receipt from the stored display result and skips direct readback for redacted, collapsed or malformed results.

For an ordinary voice Run using OpenAI Responses, describe the facts that every successful confirmation contains. For example, a cart tool can declare `voiceReceipt: { coverage: 'The saved cart’s total number of tacos and the number without cheese.' }`. When choosing its first tool call, the model can request that the Run finish with this receipt. GAIA uses the actual saved confirmation after one successful invocation. A request that also needs a price, an explanation or another operation continues through the Run. Existing tools can keep `voiceReceipt: true` for committed updates and the existing first-tool proposal path.

For a lookup, `voiceAnswer` formats the visible result of the completed call. Set `voiceAnswerCoverage` to the facts the formatter includes, and use a closed argument schema to opt into ordinary Run readback. For example, the weather tool covers the location, current temperature, unit and conditions. A request to compare cities or explain the forecast still needs the Run to continue.

GAIA sends the saved confirmation to GPT-Live as speakable text. For orders, amounts and other values that must be heard correctly, verify the browser or device audio against the committed receipt. The provider can produce a correct caption while speaking a different value.

An application can supply menu rules in conversation instructions, select its ordering tools and implement `voiceResource({ userId, conversationId, signal })` on the tool to read the current cart. The reader returns the same three public fields. An empty cart can start at revision zero. Check the expected revision in the handler before changing a cart or placing an order.

Live sends `voice.tool.committed` with `runId`, `resourceId`, `revision` and `confirmation`. An order board can apply a newer revision immediately. A reconnecting order board should load its current state from the application. A single eligible request can finish with the saved confirmation after the Run's approval and final-answer checks. Requests with further work continue through the Run.

## Conversational progress

Live receives the same task-state updates throughout execution. Its conversation prompt asks
follow-up progress remarks to describe the confirmed stage, what is still pending or the next
step, instead of repeating a generic acknowledgment. Accepted work is not described as already
running. Updates must not invent tool activity, results or completion estimates, and should leave
room for the user to speak. Prompt instructions guide this behavior; they cannot guarantee exact
wording or acknowledgment frequency.

## Recording and replay

For calls with aligned assistant recordings, interactive primary audio, timestamped assistant
archival and full-call stereo recording have different sources and clocks. A clear live call
can still have a partial saved assistant clip.

- Compare the same session, provider epoch and sample range through received frames, immutable
  archive, extracted clip and primary playback. Received-but-unsaved loss is an application defect;
  absent source frames require separate transport/provider investigation.
- Preserve `partial` or `unavailable` when required samples are missing or conflicting. Matching
  clip/archive bytes proves extraction fidelity, not complete source coverage or word-perfect audio.
- A preparing clip needs current caption-revision, extraction-claim and source-coverage checks.
  An obsolete revision must not block a newer finalization. Do not substitute synthesized speech
  or the whole call when a message's original audio is unavailable.
- Keep each media worker's spool writable and persistent while finalization/recovery remains.
  Do not delete active manifests or share a writable spool among independent workers.
- Export/replay must use GAIA Media ownership and refreshed access. HTTP 200 alone does not prove
  successful playback or headset audibility.

After End Call, a clip may become replayable before other clips finish. Early replay requires a
saved extraction made after the media producer and archive drained, matching the current caption
revision, neighboring caption boundaries and session/media generation. Failed drains and missing
proof retain the conservative finalization gate. Late source evidence invalidates affected clips.
Finalized means extraction has settled; it does not turn partial source coverage into complete audio.
Clip extraction batches owner-scoped archive metadata reads while downloading and writing one
audio segment at a time. Replay lookup reads captions and finalization ownership concurrently,
but waits for both before reading the clip association.

The browser stops microphone and playback immediately on End Call, but keeps the control channel
open for up to 30 seconds to receive clip-ready notifications, closing earlier when the server
confirms closure. Replay also retains polling as a fallback.

Message replay settles provisional captions and uses bounded acoustic padding. See
[recording semantics](../../core-concepts/live.md#gaia-recordings-and-private-replay) for the
coverage states, boundary policy, opt-in recording and export contract.
Client replay during an active call follows exclusive audio ownership and presents the call-state
notification instead of playing competing audio.

## Known limits

- Spoken results are generated from authoritative backend context. Captions and speech can
  misstate an identifier even when the saved task result is correct. Exact readback is not guaranteed;
  inspect Task details for the authoritative value.
- Provider startup and interpretation may fail or time out. Retain the original failure when a retry
  succeeds; success does not explain the original cause.
- Missing reflected source audio remains partial. Neither a complete archive write nor a successful
  transcription establishes full acoustic coverage.
- A tested hosting/transport combination does not qualify every client or deployment.
  Microphone/headset audibility, native audio routes and Azure hosting need their own evidence.

## Qualification checklist

Use disposable data and simulated actions for failure tests. Preserve active user calls, unrelated
services, pending approvals and recording recovery work.

1. Record source/package/image identities, effective configuration and actual transport.
2. Verify disabled voice and normal text tools/approvals; then start the chosen voice host with its
   required native package, Node flags, storage and authentication.
3. Test weather/calculator, direct and discovery-dependent actions, exact approval/rejection,
   stale consent, simultaneous UI/voice decisions, corrections, concurrent work, cancellation and two independent images.
4. Exercise reconnect, lease loss, child/worker failure and drain without duplicated actions.
   In Kubernetes, separately test rolling replacement during an active call and durable spool retention.
5. Verify first replay, original audio, partial coverage labels, active-call notification,
   finalization, export and history after reload.
6. Run sustained-call renewal and repeated-call cleanup on the same final artifacts.
7. Perform a real microphone/headset check: first words after Ready, natural interruption,
   complete audible reply and prompt return to Play after the final replayed word.

Exercise the relevant WebSocket, self-hosted LiveKit and Cloud combinations. A synthetic peer,
rendered chart or source-only test is not a real-provider call. Record each failed attempt,
distinguishing application defects, harness failures and inaccessible checks.
