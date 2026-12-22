# Live voice in GAIA

GAIA carries voice calls over an authenticated WebSocket or a GAIA-issued LiveKit room. GAIA owns conversation state, tool approvals, transcripts and recordings. Its media host connects to the selected voice provider. Enable each provider separately.

Install `@gaia-framework/backend-core` normally. It automatically requests the separate native
`@gaia-framework/voice-media-runtime` package as an optional dependency. Local voice requires that
runtime to install and initialize successfully; disabled-voice and external-only APIs do not load it.
See the [consumer walkthrough](../using-gaia/live/live-consumers.md) for both startup APIs, all hosting
modes and the required Node/platform settings. The standard backend image includes native
voice support on Debian Bookworm. Independently deployed media workers use the same framework
bootstrap through `startVoiceMediaWorker()`; supervised applications need no worker wrapper.

See [operations and troubleshooting](../using-gaia/live/live-voice-operations.md) for health checks, recording recovery and client diagnostics.

## Continue a call while navigating

After a GPT Live call connects, you can open another GAIA page or select **Minimize voice call**.
The web app keeps the original microphone, audio, call timer and optional companion running. The call
appears in the lower corner on wide pages. Select **Dock below navigation** to free that corner and
**Float call** to move it back. In chats and on narrow screens the panel automatically sits below
the navigation bar so the message composer stays clear. The microphone
remains live until you mute it or end the call. Recording continues if you enabled it.

Select **Return to voice call** to reopen the original conversation. The headset in another chat also
takes you back to that call. Typing in the other chat stays separate. To review a request for approval,
return to the call. The small panel keeps captions and request details out of the page you are viewing.

This works inside one authenticated web app tab. Refreshing or closing the tab, signing out, changing
accounts or deleting the original conversation releases the call. The legacy Realtime transport keeps
its previous page-scoped behavior.

Wait for **Ready** before leaving the conversation. Switching chats during setup cancels that attempt.
Voice guidance stays with the conversation and the selected runtime. Starting a call from New Chat
keeps the setup when GAIA creates the conversation.

## AI Companion

In the web app, turn off **Settings → AI Companion → Enable AI Companion** to hide the preview,
in-call control, chat character and background window. This stops new companion requests and keeps
your other choices for this account on this browser. Calls and tasks continue. Turning it back on
restores the in-call button. Automatic display applies when you start a new call.
Changes to companion preferences apply across open tabs for the same account in this browser.
Turning on Expressive mode applies to future sends. A message already queued or submitted while
it was off remains ineligible for dialogue interpretation.

When enabled, select **AI Companion** in a voice call to show or hide the character.
Under **Settings → AI Companion**, choose **Calm**, **Balanced** (default) or
**Lively**, or enable automatic display for your account on this browser. Automatic display is off by
default. **Always show a still image** and the system reduced-motion preference both suppress animated
reactions and their AI requests.

The animated view needs a browser that supports transferring a canvas to a worker and running
WebGL 2 there. The web call shows a still character during startup. On a visible stage the worker
has 12 seconds to acknowledge startup. Once it responds, it has up to 30 seconds to load
the model, compile shaders and draw the first frame. A failure or timeout gets one retry
with a fresh canvas. AI reactions start only after the first frame appears.
If animation remains unavailable, the call continues with a still character. On a slow
device, try **Always show a still image** to keep the status without loading the 3D model.
Use the preview in Settings to check motion on the current device. The preview uses local
animation only.

The bundled Nginx configuration allows WebAssembly for the fingerprinted renderer worker so it
can decode the model. If you serve the frontend behind a custom content security policy, allow
`'wasm-unsafe-eval'` in `script-src` for that worker response only. Keep the document policy intact.
See the [custom NGINX example](./nginx.md#ai-companion-webassembly-for-custom-proxies)
for the worker rule and steps to verify it in your browser.

Voice and expressive chat reactions use the same AI configuration. Configure the backend separately from the voice model.

```yaml
voiceMedia:
  companionModel: openai/gpt-6-luna
```

The bundled YAML reads `VOICE_MEDIA_COMPANION_MODEL`. To use the default Luna Decisions
integration, provide `OPENAI_API_KEY` through the server's secret configuration and set
these backend environment variables.

```dotenv
OPENAI_LLM_PROVIDER_ENABLED=true
VOICE_MEDIA_COMPANION_MODEL=openai/gpt-6-luna
```

These settings configure the reaction model. Each user chooses where the character appears.
**Activity** and the local preview require no reaction provider. To use another model,
specify its registered `provider/model` name. The provider must declare support for tool-free
completion and enforced structured output for that model. Choose a model that can respond within the
2.4-second decision deadline. Missing credentials, invalid results and timeouts leave the call running
without a new reaction. GAIA never switches to a keyword classifier or a different model.

**Lively** encourages more participation while leaving the performance to the model.
On follow-up turns, recently used gestures and expressions are marked as familiar and stay
available. Light delivery still allows visible gestures. Deliberate stillness keeps the hands
at rest. Calm mode and emotionally sensitive moods continue to limit big movements.

During startup, the web call can hold one opted-in caller caption locally (up to 480 characters).
It can use that caption only after the first frame draws, while the tab is visible and the update
is less than 2.4 seconds old. For an unfinished caller caption when a reply starts, the animation
waits up to 250 ms for late words. Voice playback continues independently.

A single decision can select a main gesture and an optional reaction sequence. The web renderer plays
the lead and bridge before the main pose, then waits for a break in speech to settle. When you start
speaking again, the renderer drops any remaining gestures. The voice transport handles audio interruption
separately. Moving between the header, modal and minimized panel keeps the same animated character.

While the animated companion is visible, each new caller turn can incur an additional model request.
The provider receives up to four recent captions (up to 480 characters each), the current style, the
last direction and up to four recent gesture and expression pairs. The director receives no audio
and has no tools. Hiding the companion or ending the call clears its temporary conversation context.
The call's normal transcript and recording settings still apply.

For troubleshooting, the backend's normal debug log records `Companion direction` with elapsed
time, outcome and validated pose labels. These events omit captions, account and session IDs,
audio, memory excerpts and provider error bodies. In the web app, the existing `gaia:voice-timing`
events include `companion.renderer.*` for startup, `companion.direction.*` for requests and
`companion.sequence.*` for main pose dispatch or interruption. A dispatched pose can still be
interrupted before it is visible. These diagnostics do not require a companion-specific flag.

**Personalize AI reactions** is an optional setting for the current account
on this browser. When enabled, GAIA can send the configured reaction model up to two eligible preference
excerpts and two active identity traits, each at most 180 characters. GAIA checks the conversation and
project scope again for each turn. Fresh chats skip the lookup. This option creates no separate memory
store. A spoken change to expressiveness applies to the current call.

Work on a voice task can also trigger a decision. These requests carry an activity label, presentation
state and an empty caption list. They exclude tool arguments, results and memory excerpts. The web app
combines rapid status changes. The companion cannot approve a tool or perform work, and the task card
remains the source of truth for its outcome.

The SDK method `voiceSessions.decideCompanion(sessionId, request, signal?)` uses
`POST /voice/sessions/{sessionId}/companion-direction` on the v1 API. It requires an authenticated
caller with an active, unexpired session they own. Each backend process permits eight simultaneous
decisions, one per user, with at least 400 ms between starts and up to 30 requests per user per minute.

### Text chats and background tasks

Under **Settings → AI Companion**, try a sample motion without opening the microphone or calling a
model. Each account on this browser starts with text and background modes off. The new chat screen
keeps the GAIA logo. When text mode is on, the active reply shows a single companion status from
the start, in place of the running row and typing dots. It stays with a pending approval. Dismissing
it restores the standard status for that task and leaves the approval pending. The usual status and
duration return to the transcript after the reaction settles. Existing messages never acquire
permanent animated avatars.

On success, the companion lets the current gesture finish and briefly relaxes its eyes before
the card fades out. With run status hidden, the card closes completely. Failed and cancelled
runs skip the success expression. A reaction timeout never approves a tool or ends a run.

| Setting | Behavior |
| --- | --- |
| **Text chats → Activity** | Show local progress and quiet movement. No additional AI request. |
| **Text chats → Expressive (AI)** | Let the configured model direct a reaction to an eligible new message when the character is visible. |
| **Background tasks → Key updates** | Show approval requests and outcomes of longer chat tasks while on another page. |
| **Background tasks → All activity** | Also show work in progress. Select **Open chat** to return. |

The window follows chat runs tracked by this browser, including work that needs approval. It is not
a monitor for every scheduled job. It stays clear of chat inputs and docks below the header on narrow
screens. Dismissing the companion leaves the run active. **Review request** returns to the conversation
for approval. A voice call takes precedence. Closing a browser tab does not keep the renderer alive.

When another chat is answering, background updates use a compact panel with a link back to the task.
The inline chat keeps the animated character. Computer runs waiting for budget or recovery show a
paused status until work resumes. Select **Open chat** to review the next step.

Expressive mode can make one dialogue decision per eligible new turn plus at most one longer tool
activity decision and one approval decision. The server reads up to 480 UTF-16 units from the end of
the triggering user text. It excludes conversation history, attachments, reasoning, tool arguments
and results. Optional personalization follows the same scope rules as voice. Activity decisions
carry status and presentation labels only. Composing, navigation, restoring old turns, and streaming
individual tokens do not initiate extra model calls. A late or unavailable reaction never blocks the answer.

The SDK method `runs.decideCompanion(runId, input, { signal })` uses
`POST /runs/{runId}/companion/decisions` on the v1 API. It requires access to the authenticated user's
own run and conversation. Choose either `{ dialogue: true }` with explicit user consent or an activity
such as `{ activity: 'researching' }`. Both use the shared voice and chat decision budget.
No microphone, voice session or tool permission is required to request a presentation cue.

## Reading guide

| Guide | What belongs there |
| --- | --- |
| This page | Architecture, transport configuration, task/approval contracts, client protocol and original-audio replay |
| [Application consumers](../using-gaia/live/live-consumers.md) | One-package installation, both startup APIs and runnable examples for all hosting modes |
| [Hosting and deployment](../using-gaia/live/live-hosting.md) | Processes, storage, containers, Helm and release ownership |
| [Operations and troubleshooting](../using-gaia/live/live-voice-operations.md) | Startup failures, health, latency diagnostics, recording gaps and deployment qualification |

## Why GAIA owns the voice workflow

By default, GAIA uses client delegation to connect spoken requests to its existing Run and tool execution
services. The client in this arrangement is the GAIA backend; browser clients do not become the
execution authority. The voice layer interprets conversational input and presents outcomes, while
Runs retain execution, approval and recovery authority.

A basic voice integration could forward a request to a tool and return its result. GAIA supports
additional behavior because accepted work and conversation history must remain usable beyond a
single audio connection:

| Requirement | Why GAIA supports it |
| --- | --- |
| Concurrent durable tasks and recovery | Accepted work can overlap or outlast a call. Reconnecting must recover task state without blindly starting the same work again. |
| Corrections and cancellation | Spoken requests can change while work is pending. Current input and task ownership must be checked before applying a decision; cancellation cannot undo an effect that already happened. |
| Exact approvals and duplicate-action protection | Consent must identify the current operation and arguments. Durable operation records prevent automatic retries of uncertain actions; they cannot guarantee exactly-once effects in an external system. |
| Multiple hosting modes and transports | Inline, supervised and external hosting serve different deployment needs. WebSocket audio and local or Cloud LiveKit share the application workflow. This flexibility adds qualification work; it is not a requirement of delegation itself. |
| Original audio, replay and coverage reporting | Conversation history needs the recorded reply, with explicit missing or partial audio. A saved file does not establish complete coverage or prove that the user heard it. |

These responsibilities explain the separate intake, review, task, session and recording services.
`VoiceDelegationCoordinator` owns orchestration and delegates review preparation, decision application
and result delivery to focused collaborators. Domain functions calculate coverage and transcript
projection; ports separate those rules from provider, storage and media implementations. Test files
verify these boundaries and their interactions. Separate files do not imply separate processes or
additional model calls.

Before committing a clarification for a new request, GAIA checks whether an unfinished task captured
by that review has since finished or gained a result. If so, interpretation refreshes with current task
state and the saved result before asking the question. The refresh retains user input and does not
re-dispatch the operation. Exact approval decisions and task-specific holds keep their existing checks.

Keep voice-specific logic focused on translating conversation into existing GAIA operations. Reuse
Run execution and approval services rather than adding another task engine. These requirements do
not justify duplicate state, repeated interpretation or unnecessary waits: measure those costs and
simplify them without weakening ownership, consent or recovery checks.

For implementation details, see [task coordination](#context-tasks-and-transcript-truth),
[approvals](#manual-and-spoken-approvals), [hosting](../using-gaia/live/live-hosting.md),
[message replay](#gaia-recordings-and-private-replay) and [ownership and layers](#ownership-and-layers).

### Comparing action latency with Realtime and hosted Responses

In [Realtime](./realtime.md), the voice model can request an eligible GAIA function directly.
GPT-Live first decides when to hand work to a backend. Client delegation also works when
the selected Run model uses the Responses API. For a clear request, GAIA can reuse one model
decision for intake and tool selection, then return the tool’s saved answer when it covers the
request. A correction or a dependent action may require further review.

With hosted Responses delegation, OpenAI supplies the voice context to a Responses model. The
model sees the functions available to the call and can propose an action. GAIA routes the
handoff through its Run workflow, which resolves the request, enforces approvals, and returns
the saved outcome. GAIA correlates each hosted function output with its `call_id` and sends
`response.create` to continue the hosted response. Direct updates to the voice model use
`delegation_id: null` in this mode. In client mode, GAIA sends task updates with the original
client delegation ID. Both modes use the same Run approval and correction checks. When a new Responses function call
carries spoken approval, GAIA returns the saved result to that call after matching the Run,
approval request, and approved arguments. This also applies when the caller reconnects before approving.

For a tool with a saved receipt, GAIA can verify the synthesized words before sending its
audio to the caller. A late caption for speech that ended before the receipt does not interrupt
that readback. New speech can interrupt it, and a newer saved revision supersedes it.

Set the default for new calls in the backend configuration. `responsesModel` takes an OpenAI model ID and applies only to hosted delegation.

```yaml
voiceMedia:
  delegationMode: client
  responsesModel: gpt-6.2-sol
```

In the web app, expand **Assistants** in the sidebar. Open the assistant’s menu, choose **Edit**,
select **Provider (Responses)** under **Live voice tool handling**, and save. Select the assistant and
start a new voice call. Calls without an assistant use the backend default.
To set the same preference through the API, send `{"voiceDelegationMode":"responses"}` to
`PATCH /api/v1/assistants/{id}`. Use `"client"` to select client delegation explicitly or
`null` to inherit the backend default. Start a new call with that assistant to pick up the
change. For one call, select a model that offers both modes in the voice dialog or conversation header, open
**Advanced → Tool handling**, and choose **GAIA (client)** or **Provider (Responses)** before
connecting. **Use assistant default** shows the inherited mode. A reconnect resumes the mode
saved on the original voice session. Sessions created before mode selection was available
resume with client delegation.
[OpenAI delegation guide](https://developers.openai.com/api/docs/guides/live-delegation).

To compare the caller’s wait, replay the same audio and measure from the last requested detail to
the saved effect, the visible update and the first audio that confirms the correct result. Record
when Live hands off the request and when GAIA submits the saved result for speech. Count missed
or incorrect actions and readbacks alongside timings for successful ones.
[Latency diagnostics](../using-gaia/live/live-voice-operations.md#latency-diagnostics).

## Configure the app transport

Use `apps/backend/config.yaml` for checked-in defaults and ignored `config.local.yaml` for local
overrides. There are no separate voice transport config files or transport-specific startup commands.
The existing environment-specific configuration layers still work. Base Live admission remains off;
enabling it does not change normal text chat or existing Realtime providers.

### WebSocket audio without LiveKit

Add this to your local override to carry app audio through GAIA's authenticated WebSocket. No LiveKit
server or room credentials are needed. The worker's **provider** connection still uses WebRTC.

```yaml
ai:
  speech:
    live:
      enabled: true
      clientTransport: websocket
      websocketFallbackEnabled: false
voiceMedia:
  primaryWebSocketRollback: false
  worker:
    mode: supervised
```

### GPT-Live 1.2 with live video

Select **GPT-Live-1.2 · OpenAI** for a duplex call with optional camera input.
Existing GPT-Live 1.1 calls and saved selections keep working without video.
The server needs an OpenAI key, GPT-Live enabled, and a matching media worker.
Deploy the API and media worker together. The worker negotiates H.264 on the
[same provider WebRTC connection](https://developers.openai.com/api/docs/guides/voice-webrtc?api=live#share-video)
as microphone audio. Both GAIA app transports support this. Provider WebSocket rollback is audio-only.

```yaml
ai:
  speech:
    live:
      enabled: true
      openai:
        videoEnabled: true
        videoStreamFps: 30
        includeInputAudio: false
```

On the web, connect first. Use **Share video → Preview camera → Share camera**.
You can also choose a screen or window in supported browsers. In the native apps, use the
camera action on the connected call. New calls start with sharing off. Microphone mute leaves
video running. **Stop sharing** ends capture while the conversation continues.

The web, Android, Windows and iOS clients open a full-screen camera view with call controls and captions.
The local preview is independent of the upload. Camera access ends when the view closes.
On supported devices they stream H.264 at up to 30 fps by default. Operators can set
`ai.speech.live.openai.videoStreamFps` from 1 to 60. Higher rates require a capable
camera and encoder and can increase network use and battery drain. GPT-Live 1.2 requires
H.264 streaming. If the encoder is unavailable, audio continues without video.
The model samples the stream, so hold details still for a few seconds.
GAIA keeps camera frames out of chat history, media storage, and audio recordings.
Earlier frames can still inform the current conversation, and spoken descriptions can appear in transcripts.

- **GAIA (client)** lets GPT-Live discuss the view directly. Delegated GAIA tasks do not
  automatically receive camera images. Attach a still separately if a task needs a saved image.
- **Provider (Responses)** allows GPT-Live to include up to eight sampled frames per delegation,
  including recent frames shortly after sharing stops. Choose an image-capable Responses model.
  These images count as additional input. See [OpenAI's delegation guide](https://developers.openai.com/api/docs/guides/live-delegation#add-images-and-visual-context).
- The separate [caller audio option](https://developers.openai.com/api/docs/guides/live-delegation#include-the-callers-audio)
  defaults to off. For managed OpenAI 1.2 with Provider (Responses), set
  `voiceMedia.responsesModel: gpt-6.3-astra` and `ai.speech.live.openai.includeInputAudio: true`
  to send up to 15 seconds from the end of the caller's latest turn with the transcript.
  This option does not control video or call recording.

#### Which model handles tools?

**Provider (Responses)** adds an OpenAI-hosted planning step. The model selected by
`voiceMedia.responsesModel` can propose a GAIA function. GAIA still checks the request,
applies permissions and approvals, and runs the tool. The separate `voiceMedia.backendModels`
settings control GAIA's intent review and task execution in both handling modes.
When those settings point to another provider, that provider can receive delegated
conversation and tool context. A spoken request for permission alone cannot authorize a tool.

For example, to keep these steps on OpenAI, enable the OpenAI LLM provider and use
the following settings. These backend model choices also affect other GAIA voice calls.

```yaml
voiceMedia:
  responsesModel: gpt-6.2-sol
  singleDecisionTools: true
  backendModels:
    intent: openai/gpt-6-luna
    intentReasoningEffort: low
    run: openai/gpt-6-luna
    runReasoningEffort: low
```

### Meta Muse Realtime Voice

Set `META_LIVE_ENABLED=true` and supply `META_API_KEY` on the server. Use a key with
access to Muse Realtime Voice and, for hosted reasoning, the configured Muse model.
Keep the API and voice workers on the same version and configuration. The voice switch is
independent of Meta chat and transcription. Choose **Muse Realtime Voice 1.0** in the
Live model picker and select a voice before connecting. The default voice is `jade`.

| Tool handling | How a request reaches GAIA |
| --- | --- |
| GAIA (client) | Muse hands the spoken request to GAIA. The reasoning models in `voiceMedia.backendModels` decide what to do. The app never needs a Meta key. |
| Provider (Responses) | Meta supplies the conversation and the selected function definitions to a Muse reasoning model. GAIA reviews the caller's request and enforces permissions and approvals before executing any proposed work. Meta bills this reasoning separately. |

Both modes send microphone audio and the prepared conversation context to Meta. Muse
speaks the answer, including approval questions and later outcomes from Activity.
After a disconnect GAIA opens a new provider session with recent history. An in-flight
GAIA task retains its own lifecycle. Check Activity before repeating a request.
Camera streaming is unavailable for Muse. Images sent through chat use GAIA's separate
analysis path. Assistant clips and optional full-call recordings follow the existing storage policy.

Both modes show live captions for you and Muse. Text appears in short bursts and can
change as the speaker continues. A partial “yes” never authorizes a tool. GAIA uses
the final transcript for conversation history and approval review. If you interrupt
Muse, the unfinished caption clears and an interrupted approval question does not
count as a completed question.

The supplied YAML uses the following defaults. Keep secrets out of source control.

```yaml
ai:
  speech:
    live:
      meta:
        enabled: true
        endpointingDelayMs: 600
        responsesModel: muse-ember-1.1
        reasoningEffort: low
voiceMedia:
  delegationMode: client
```

The example turns Muse on. In the supplied configuration it starts disabled.
Set these variables on the backend and workers. The YAML keys below are relative
to `ai.speech.live.meta` except for the shared API key.

| Environment variable | YAML key | Default and accepted values |
| --- | --- | --- |
| `META_API_KEY` | `ai.llm.providers.meta.apiKey` | Required server secret. The Meta chat switch can stay off. |
| `META_LIVE_ENABLED` | `enabled` | `false`. Set to `true` to offer Muse. |
| `META_LIVE_ENDPOINTING_DELAY_MS` | `endpointingDelayMs` | `600`. Choose 200, 400, 600, 800 or 1000 ms of silence before ending a turn. |
| `META_LIVE_MAX_OUTPUT_TOKENS` | `maxOutputTokens` | Leave blank for Meta's default or specify a positive integer per spoken reply. |
| `META_LIVE_RESPONSES_MODEL` | `responsesModel` | `muse-ember-1.1`. Choose a Muse reasoning model your key can use. |
| `META_LIVE_REASONING_EFFORT` | `reasoningEffort` | `low`. Hosted options are `low`, `medium`, `high`, `xhigh` and `max`, subject to model support. |

#### Moving between GPT-Live and Muse

Both models use GAIA's `/live` route. Pick `meta:muse-realtime-voice-1.0` for Muse.
You can leave `GPT_LIVE_ENABLED` off. Muse needs a voice media worker and connects to
Meta over a server-side WebSocket, even when a client uses WebRTC to reach GAIA.
With storage enabled, Muse saves individual assistant reply clips as well as
optional full-call recordings. Azure GPT-Live offers session replay without individual clips.

The **Tool handling** choice for a new call overrides the assistant preference,
which overrides `voiceMedia.delegationMode` (`GPT_LIVE_DELEGATION_MODE`, default
`client`). The existing `GPT_LIVE_CLIENT_TRANSPORT`, `GPT_LIVE_WEBSOCKET_FALLBACK_ENABLED`
and `GPT_LIVE_FULL_CALL_RECORDING_ENABLED` settings also apply to Muse.
For **Provider (Responses)**, Muse uses the Meta settings above. GPT-Live uses
`voiceMedia.responsesModel` (`GPT_LIVE_RESPONSES_MODEL`). Switching to Muse does
not send the call to OpenAI unless you separately configure an OpenAI model for GAIA work.

Modes are fixed for the call. Muse uses Meta's [voice WebSocket and Responses delegation](https://dev.meta.ai/docs/muse-realtime-voice).
Only GAIA's selected functions are advertised. Meta's independently executed web search is
excluded so tool access stays under GAIA policy.

### Gemini Live 1 and Gemini Live Duplex 1

Enable the Gemini API on the backend and every voice media worker. Use the same Google AI API key as the Google provider. You can keep GPT-Live disabled and choose the chat model for GAIA tasks independently.

```dotenv
GOOGLE_AI_API_KEY=your-gemini-api-key
GOOGLE_LIVE_ENABLED=true
GOOGLE_LIVE_VIDEO_ENABLED=true
GOOGLE_LIVE_THINKING_LEVEL=low
```

The equivalent settings are `ai.llm.providers.google.apiKey`, `ai.speech.live.google.enabled` and `ai.speech.live.google.videoEnabled`. Set the last option to `false` to disable camera and screen sharing for both models. Optionally set `ai.speech.live.google.thinkingLevel` to `low`, `medium` or `high`. Both models default to low for faster tool responses. Restart the API and workers after changing these settings.

Select a model in the voice picker. Both start with the Fola voice and support spoken tasks.

| Model | Call behavior | Extra inputs |
| --- | --- | --- |
| Gemini Live 1 (`google:gemini-live-1`) | Takes turns and can interrupt playback when you start speaking | Camera frames, typed context and GAIA's saved image workflow |
| Gemini Live Duplex 1 (`google:gemini-live-duplex-1`) | Listens and speaks at the same time, including brief acknowledgments | Camera frames during the call. Discrete text and image turns are unavailable. |

Camera sharing starts off. In the web app, connect to a call and choose **Share video → Preview camera**. Choose a built-in or USB webcam if several cameras are available. Only you can see the preview until you select **Share camera**. Switching cameras returns to a private preview. To share a window or screen instead, choose **Share screen** in a browser that supports it. Hiding the tab stops capture.

The app sends up to one JPEG per second, up to 128 KiB per frame. Muting the microphone leaves video on. Stop sharing to end capture. GAIA does not save or replay those frames, but spoken descriptions can appear in the transcript. Small print and fast movement can be missed. Google may still refer to a recent frame briefly after sharing stops.

The media worker connects to [Live Interactions](https://aistudio.google.com/docs/live-api/live-interactions) over a server-side WebSocket using `store: false`. No provider key, thought signature or interaction handle is required in a saved conversation. A planned upstream reconnect can reuse the active handle in memory. A replacement call uses GAIA's authorized conversation context. While the microphone is muted, Duplex receives synthetic silence to keep the conversation moving. The call can still incur charges.

Both models delegate to GAIA. The OpenAI-hosted Responses option is unavailable on Google calls. GAIA checks the transcript, selected tools and permissions. For example, current conditions require an enabled weather tool in the conversation. If a task reports that it lacks access, the voice model should explain that limitation.

For an action that requires permission, confirm the operation and its inputs before approving. In the web app, **Review approval** opens the request in **Activity**. Eligible requests also allow a spoken decision. An acknowledgment from the voice model is not proof that an action ran. Check **Task details** for the actual outcome. Approvals and durable tasks remain available after hang-up.

#### Choosing the reasoning model

The Gemini voice handles speech. GAIA uses the conversation's model for delegated tasks unless you set `voiceMedia.backendModels` in the backend YAML. This example keeps both roles on Google.

```yaml
voiceMedia:
  singleDecisionTools: true
  backendModels:
    intent: google/gemini-3.5-flash
    intentReasoningEffort: minimal
    run: google/gemini-3.5-flash
    runReasoningEffort: minimal
```

For Gemini speech with OpenAI reasoning, enable the OpenAI LLM provider and replace both model values with `openai/gpt-6-luna` and both efforts with `none`. The call still uses GAIA's client delegation. The delegated conversation and tool data go to the chosen reasoning provider. The settings apply to new Live sessions across voice providers. They leave ordinary chat settings unchanged.

With `singleDecisionTools: true`, GAIA still interprets the caller's intent. When both roles use the same model and reasoning effort, one model call can interpret a fresh spoken request and select its first tool. GAIA validates the proposed arguments, permissions and approval requirements before execution. A complete verified answer can go directly to the voice model without another reasoning call.

Google, Vertex, OpenAI and Azure adapters support this optimization on compatible models. If the request needs review, the roles differ, or you set `voiceMedia.singleDecisionTools` to `false`, GAIA uses the normal review and planning path. The voice model and the reasoning model can still be from different providers.

Set `voiceMedia.singleDecisionTimeoutMs` or `VOICE_MEDIA_SINGLE_DECISION_TIMEOUT_MS` to limit the wait for that first decision. The default is 8,000 ms. The allowed range is 500–8,000 ms. This budget applies to eligible calls across voice providers, including GPT Live. It starts when GAIA requests the first decision. It leaves room for ordinary intent review inside the 20-second review deadline. It never limits tool execution or the time a caller has to approve a request.

For `openai/gpt-6-luna`, the selector requests a JSON object and supplies the schema in the instructions. GAIA validates the decision and arguments locally and still requires the usual permissions and approvals. This applies only to the voice selector. Ordinary structured responses keep their configured format.

When tuning latency, look for `Voice first-tool decision unavailable` in the backend logs. A `timeout` means ordinary review took over after the configured wait. A longer budget can avoid duplicate reasoning work for slower decisions. It also increases the wait when the selector stalls. Measure the voice handoff, model decision, tool execution and spoken response separately before changing it.

Use `voiceMedia.singleDecisionTimeoutOverrides` for a particular **reasoning model**. Each exact provider/model key wins over the shared default. This example keeps Luna at eight seconds even if the shared default changes. A Gemini voice using Luna gets Luna's budget, as does a GPT voice using Luna.

```yaml
voiceMedia:
  singleDecisionTimeoutMs: 8000
  singleDecisionTimeoutOverrides:
    "google/gemini-3.5-flash": 5000
    "openai/gpt-6-luna": 8000
  speculativeToolPlanningShadow: false
```

#### Measuring early tool selection

Enable `voiceMedia.speculativeToolPlanningShadow` or `VOICE_MEDIA_SPECULATIVE_TOOL_PLANNING_SHADOW=true` only for experiments. It defaults to off and requires `singleDecisionTools`. In a fresh client-delegated call with matching reasoning roles, GAIA can sample one saved spoken turn after a 400 ms pause in caption updates, before the provider hands off the task. Calls with prior conversation history, multiple user captions or pending work are excluded. The sample can send **unfinished speech** and authorized context to the reasoning provider and cost an extra model request. It can also compete for rate limits.

The sample cannot run tools, approve work, speak or replace the normal decision. GAIA discards the prediction on a correction, call closure or eight-second expiry. It never waits for the prediction. Look for `Voice shadow planning` in the backend logs. A `match` requires the same input, planning context, function schema, arguments and receipt policy. A positive `leadMs` means the prediction was ready before normal selection began. A `late` prediction was still pending when selection finished. Neither measurement is a reduction in caller wait time.

#### Long tasks and on-screen decisions

Both Gemini Live models use the selected live voice for approval questions and final answers. GAIA sends the public approval question or verified result. There is no separate text-to-speech request. For sensitive arguments or long, formatted results, review the details in **Activity**.

For calls that depend on hearing an approval question, prefer **Gemini Live 1**. [Google's Duplex guide](https://aistudio.google.com/docs/live-api/duplex) recommends the turn-based model for workflows that depend on predictable tool calls.

Duplex can miss a spoken question. GAIA briefly holds pending approval audio and captions to check for the prepared instruction or a single, explicit permission question. Paraphrase detection is limited to English. Long narration, ambiguous wording or an attempted answer may be suppressed. Use **Activity** to inspect the action and arguments even when the call is quiet. The action stays blocked until GAIA records a valid decision.

Live 1 keeps the original function call open. After six seconds with a single request still pending, GAIA sends one silent reminder to wait for the verified result. This reminder is skipped during reconnection.

Duplex receives updates through a function call. GAIA asks it to open a read-only status check alongside the approval question or after 18 seconds of work. A check normally waits up to 15 seconds. A check opened while a person reviews an approval can wait up to 45 seconds so a button press can reach the model without a second check. GAIA asks Duplex to renew the check silently while work remains. These timers never cancel a task, expire an approval or repeat an action.

Both models generate their own spoken answers. Once the model requests work, GAIA suppresses speculative speech and captions until the matching update or a new caller turn. Duplex can still speak before handing off, skip a check or paraphrase a result. If it misses a spoken approval prompt, use **Activity** to review and decide. A spoken guess never authorizes an action. Ask for a status update or open **Activity** to verify the saved outcome.

These models use the Gemini Developer API. Existing Vertex AI and Google Realtime models keep their separate settings. See the [Duplex guide](https://aistudio.google.com/docs/live-api/duplex) for overlap, language and video limitations.

### Familiar-1 speech-to-speech

Enable Familiar on the API and the voice media worker. For local or Compose installs, set the backend environment variables below.

```dotenv
FAMILIAR_IO_LIVE_ENABLED=true
FAMILIAR_IO_API_KEY=your-familiar-api-key
FAMILIAR_IO_API_URL=https://api.familiar.io/v1
```

Restart GAIA and the worker, then select **Familiar-1** in the voice model picker. Choose Leo, Mia, or Zoe. The model starts the conversation and supports spoken English. Familiar supplies audio only. Captions, typed input, delegation, and recording are unavailable for this model. Familiar ends a call after five minutes. [Familiar Live API](https://familiar.io/docs)

The worker connects to Familiar over WebRTC and requires outbound UDP. The app connection follows `ai.speech.live.clientTransport`, which defaults to `websocket`. App WebSockets work without a LiveKit server. To use WebRTC between the app and the worker, configure LiveKit below. Familiar can run independently of GPT-Live.

### WebRTC audio with local/self-hosted LiveKit

Use an existing LiveKit server and an explicit connection. Keep credentials in local configuration
or environment variables. LiveKit signaling must be reachable by the browser; an HTTPS tunnel alone
does not carry its UDP media. Use a public `wss://` signaling URL for an HTTPS frontend.

```yaml
ai:
  speech:
    live:
      enabled: true
      clientTransport: webrtc
      websocketFallbackEnabled: true
voiceMedia:
  primaryWebSocketRollback: false
  worker:
    mode: supervised
  livekit:
    connectionSource: explicit
    connection:
      deployment: self_hosted
      apiUrl: ${VOICE_MEDIA_LIVEKIT_API_URL}
      websocketUrl: ${VOICE_MEDIA_LIVEKIT_WEBSOCKET_URL}
      apiKey: ${VOICE_MEDIA_LIVEKIT_API_KEY}
      apiSecret: ${VOICE_MEDIA_LIVEKIT_API_SECRET}
```

Fallback affects only app audio: if the app cannot establish RTC, it may use GAIA WebSocket audio.
Set `websocketFallbackEnabled: false` when specifically qualifying the RTC path.

### WebRTC audio with LiveKit Cloud

Use the same WebRTC app settings, then choose one of the existing connection sources:

- Set `voiceMedia.livekit.connectionSource: explicit` and supply the connection above with
  `deployment: cloud` and your Cloud API/signaling URLs and credentials.
- Set `voiceMedia.livekit.connectionSource: realtimeMedia` to reuse `realtimeMedia.deployment: cloud`,
  `apiUrl`, `websocketUrl`, `apiKey` and `apiSecret`. Device/camera media may remain disabled;
  voice does not require camera Ingress or Egress.

Transport selection does not grant full-call recording permission. Configure
`ai.speech.live.fullCallRecordingEnabled` separately; the user recording toggle starts off each call.

### Build and start

With Node 24 and installed Yarn dependencies, run the ordinary commands from the monorepo root:

```sh
yarn build:backend
yarn workspace @gaia-framework/backend start:proxy
```

`yarn build:backend` calls the backend application's build, which first runs the root
`build:backend-dependencies` script. That compiles the connected-device protocol, native voice
runtime and **backend-core**, followed by the application itself. `build:compile` means the
package's clean/TypeScript step; it does not skip backend-core compilation. Each package retains
its own tsconfig. Yarn makes the uniquely named colon script available across workspaces through
[global script resolution](https://yarnpkg.com/features/workspaces#global-scripts).

The backend build includes the native runtime package and `build/workers/voice-media.js`.
There is no second TypeScript config or follow-up worker build. `start:proxy` retains the normal
environment, database and object-storage preparation. Keep nginx/ngrok in front of it as usual.
Source development uses `yarn workspace @gaia-framework/backend dev` after building its dependencies.
No transport launcher is needed. See [operations](../using-gaia/live/live-voice-operations.md) for
external workers, deployment and acceptance commands.

### Hosting and framework consumers

Voice supports explicit inline, supervised and external hosting. Supervised remains the default
when enabled; its entrypoint is resolved from the installed framework package. Applications using
either `startGaiaBackend()` or `createGaiaBackend(...).start()` no longer need a wrapper or
source/build URL selection. Custom entrypoint overrides remain supported.

Inline borrows backend services and requires Node `--expose-gc`; native crashes share the API
process boundary. External media is independently launched. Ordinary combined workers do not
start media. Hosting is independent of WebSocket versus self-hosted/Cloud LiveKit transport.

See [voice hosting](../using-gaia/live/live-hosting.md) for packages, storage constraints,
container targets, optional Helm installation and the current qualification boundary.
For an application that installs GAIA packages, follow [Voice in an application using GAIA packages](../using-gaia/live/live-consumers.md):
it includes complete consumer entrypoints, YAML, inline/supervised commands, external worker startup
and shutdown handling. These examples preserve the application's existing tools and routes.

## Ownership and layers

```mermaid
flowchart LR
    App[React and compatible WebSocket clients] <-->|GAIA control and optional PCM| Voice[GAIA voice session]
    App <-->|Optional RTC audio| LK[Local or Cloud LiveKit]
    Voice <-->|Private control and PCM channels| Adapter[GAIA media worker]
    LK <-->|Audio tracks| Adapter
    Adapter <-->|WebRTC and timed sideband| OpenAI[OpenAI GPT-Live]
    Voice --> Delegate[GAIA delegation coordinator]
    Delegate --> Run[GAIA Runs and approvals]
    Voice --> Storage[GAIA transcripts and media]
    Run --> Storage
```

The core domain defines voice identity, capabilities, transcript/recording state, and focused ports.
Application services authorize sessions, prepare context, project captions, coordinate Runs, and recover
recordings. Infrastructure implements OpenAI transport, persistence, media encoding and upload. Root
infrastructure mounts `/live`, enforces authentication/origin constraints, owns connections and composes DI.
The OpenAI implementation lives under `openai/live`; `openai/realtime` keeps its existing protocol.

The voice model and reasoning model are independent. Selecting `gpt-live-1.1` does not replace the
conversation's reasoning model. Ordinary conversational speech stays in the voice session. Delegated
work enters GAIA's reasoning and tool harness with the owned conversation configuration.

Operators can select independent backend models for new Live sessions in YAML:

```yaml
voiceMedia:
  backendModels:
    intent: azure/gpt-6-luna
    intentReasoningEffort: low # Optional; omission preserves the provider default.
    run: azure/gpt-6-sol
    runReasoningEffort: none # Optional; applies to tool selection and answer generation.
```

Both values are optional provider-qualified model IDs. Omission preserves inheritance from the
conversation; this example is configuration syntax, not a recommendation for every workload. The
server copies configured values into the durable session identity at admission. Reconnecting or
recovering that session keeps its original values. New sessions pick up changed configuration.
Ordinary text Runs and the conversation's saved model remain unchanged. Optional
`intentReasoningEffort` applies only to interpretation, requires an explicit intent model, and is
pinned with the session. Optional `runReasoningEffort` similarly requires an explicit Run model;
it overrides only reasoning effort while retaining the conversation's other settings. It is saved
in each admitted Run snapshot, including for tool selection, answer generation and approval
resumption. Existing Run snapshots keep their settings. The provider validates supported effort
values. Neither setting changes prompts, tool authorization or post-tool continuation.
Compare correctness as well as latency before selecting a lower effort; a faster weather review
does not qualify approval, correction or concurrent-task behavior.
The Azure provider must be enabled and each selected model must map to an available deployment.
GPT-6 Sol and Luna have built-in OpenAI definitions and Azure templates, using Responses for tools.
Their documented context limit is 1,050,000 tokens with at most 128,000 output tokens
([Sol](https://developers.openai.com/api/docs/models/gpt-6-sol),
[Luna](https://developers.openai.com/api/docs/models/gpt-6-luna)). Azure deployment names can differ
from template names; configure `ai.llm.providers.azure.deployments` with the actual deployment name.
Declaring a template does not create or enable an Azure deployment.
Use [latency diagnostics](../using-gaia/live/live-voice-operations.md#latency-diagnostics) to compare
models on the same workload without weakening approvals, input validation or recovery.

### Tasks, tool calls and spoken answers

`Task details` is GAIA's presentation of backend work, not an OpenAI tool name or a second voice
conversation. A task is an admitted GAIA Run. It may produce an answer without tools (for example,
analyzing an authorized image), or invoke one or more tools (for example, a weather lookup).
`Task result` is the Run's persisted answer; a tool call is an individual capability invocation inside
that Run. Normal chat uses the same Run and approval authority and displays its answer directly.

During Live calls, GAIA sends verified result facts back to the voice session through the existing
commentary path. GPT-Live may paraphrase those facts aloud; the resulting caption and original audio
are separate from the backend result. See OpenAI's
[client delegation guide](https://developers.openai.com/api/docs/guides/live-delegation) for that
division of speech and backend work. A delivered result does not prove it was heard.

React keeps completed backend results and their tool cards inside a collapsed, keyboard-accessible
`Task details` disclosure as soon as the saved result is recovered during the call; no page refresh
or End Call is required. The task-review hook merges that result into shared conversation messages
by its saved message ID, preserving its `voice.kind: task_result`, tool content and sequence. Pushed
terminal updates trigger the existing Run recovery read; this does not add a separate polling loop.
The single **Activity** control lists accepted work and decisions needing attention. Completed work
leaves that list while its result remains in the conversation disclosure. Spoken captions remain in the main transcript, avoiding a second expanded
answer by default. Pending approvals remain explicitly reviewable and are not hidden as completed
details. The task-review dialog uses the selected theme even though it renders outside the chat
container. Saved-history disclosure styles belong to MessageList so they remain available without
an active call panel. Ending voice leaves accepted work and pending approvals intact.

Backend task results expose Copy, without a synthesized-speech button. Spoken captions expose their
original recorded-audio replay and Copy; both use the same compact icon size. Ordinary non-voice chat
keeps its existing TTS action. This keeps generated speech distinct from replaying what the caller heard.

For managed PNG/JPEG/WebP images on another origin, conversation previews resolve through GAIA's
authenticated image download before embedding a view-scoped blob URL. A storage response can be HTTP
200 but still fail browser CORS; a successful fallback used to hide that failed first request from the
visible conversation. Existing delivery deduplication, authorization and URL cleanup remain in use.
External images without a GAIA media identity retain their normal URL behavior.

`voiceInstructions` is optional per-call speech guidance, limited to 8,000 UTF-16 code units and 2,048
tokens. It supplements GAIA's voice behavior and never replaces the reasoning assistant's instructions.
GAIA saves it in the logical call and restores it on replacement; a replacement cannot silently change
it. React and Windows expose it in call configuration. Native SDK configuration exposes the same field
separately from the conversation's reasoning instructions.

For a domain-specific voice app, set the operating role in the assistant or conversation instructions.
For example, a pickup counter can identify its own store there so customers can order by item name.
Give the Live speaker the role and delegation cue in `voiceInstructions` as well. For example,
“You take pickup orders here. A caller naming an item is placing an order. Send it to the
backend and wait for the saved cart before confirming it.” The Run uses the assistant or
conversation instructions to interpret the order and applies the tool's checkout approval policy.
Selecting Client or Responses changes who receives a handoff. Both rely on the Live speaker
to initiate one. On a fresh call, if the speaker replies before GAIA receives a task or sends
a result, GAIA supplies that state once as silent context. A handoff already in progress can
finish normally. This context does not create a Run
or grant approval. Free-form speech remains possible before a result arrives. Use the saved
receipt to update the order board or carry out any downstream action.

## Provider storage is prohibited

Every Live startup explicitly sends `store: false` and the session’s selected delegation mode. There is no provider-storage
configuration, stored-session recording download, session fork, or provider-owned history recovery.
The OpenAI Responses reasoning path also sends `store: false`. Durable state remains in GAIA.

Recording uploads remain pending a durable GAIA media reference until their segment is saved. A
concurrent call deletion cannot republish a completed recording; unreferenced uploads follow the normal
media cleanup policy. Account purge removes its voice sessions. Positive deletion markers contain only
opaque session IDs and deletion times so a recording worker can remove abandoned local PCM safely;
unknown spool ownership is preserved for investigation.

A replacement connection creates a new provider session from bounded GAIA text context. It is not
provider resumption. Old microphone audio is never replayed. An uncertain external action requires
reconciliation through GAIA; a new provider connection is not permission to repeat it.

This application-storage policy describes GAIA's API requests and recovery design. It does not claim
that `store: false` changes every provider-side operational retention policy.

## Discovery and transport

`GET /api/v1/voice/models` returns configured availability, explicit runtime/route, protocol version,
provider model, voices, PCM format, and capabilities. Configured availability is distinct from verified
provider account access. For new OpenAI calls without a saved choice, clients prefer the configured Live
model marked `isDefault`, currently `openai:gpt-live-1.2`. Camera sharing starts off. You can still select
`openai:gpt-live-1.1` for audio-only calls. Saved choices take precedence while available.
The default applies within the provider and runtime. Azure deployments keep their existing routing.
A configure request that names the retired model returns `voice_model_unavailable`.

Reconnects use the model and voice saved on the session. To continue after a GPT-Live-1 call
disconnects, start a new call on an available model. The original session remains available in history, along with
its recordings and tasks. Review an outstanding approval on its original Run.

| Selection | Route | Wire contract |
| --- | --- | --- |
| OpenAI Realtime, Google Gemini Live, Azure or xAI Realtime | `/realtime` | Existing legacy contract |
| OpenAI GPT-Live 1.1 and 1.2 | `/live` | GAIA voice v1 |

Clients route using catalog fields, never model-name substring checks. Updated clients may fall back to
`/realtime/providers` when the voice catalog endpoint returns 404 or 405. An unsupported protocol must
not expose a usable Live model. Existing Realtime defaults remain the rollout default.

The first client message configures an owned conversation:

```json
{
  "version": 1,
  "id": "configure-1",
  "type": "voice.session.configure",
  "payload": {
    "conversationId": "gaia-conversation-id",
    "modelId": "openai:gpt-live-1.1",
    "voice": "marin"
  }
}
```

Choose a voice from the selected model’s `voices` list. Marin (`marin`) is the default. Other
options include Halo (`halo`), Pearl (`pearl`), Compás (`compas`) and Luciérnaga (`luciernaga`).
See [OpenAI’s voice guide](https://developers.openai.com/api/docs/guides/live-conversations#voice-options)
for regional accents and presentation.

The optional `delegationMode` field in the configure payload accepts `client` or `responses`. Omit it to inherit the assistant or backend default. When recovering a session, omit the field to resume its saved mode.

GAIA authorizes ownership before loading history. The media worker creates its own peer and data
channel, calls `client.live.create()` with its SDP offer, `store: false`, and the saved delegation mode,
attaches sideband, and applies the answer. Primary data-channel readiness and app media readiness must
both be satisfied before `voice.session.ready`. This path sends no `session.start` command. The explicit
primary-WebSocket rollback adapter retains its different startup contract. A socket upgrade is not readiness.

A client that can display and decide child-owned approvals may include
`clientCapabilities: { "transports": ["websocket", "webrtc"], "subagents": true }`
in the configure payload. List only the transports the client actually supports.
This declares client support; the conversation or Assistant must still opt into
[subagents](./subagents.md), and server policy remains authoritative. Omission
keeps accepted Live tasks on their existing execution path without delegation.

GAIA pins this capability to the call. A capable client can recover an older call,
but that call keeps delegation disabled until a new call is started. A client
without child review cannot resume a call that enabled it. Accepted tasks retain
their capability after End Call. Child approvals belong to the child Run, and
children never speak independently; the accepted parent task owns result delivery.

All Live events use an envelope; event-specific fields are inside `payload`:

```json
{
  "version": 1,
  "type": "voice.audio.delta",
  "sessionId": "gaia-session-id",
  "conversationId": "gaia-conversation-id",
  "epoch": 1,
  "generation": 1,
  "sequence": 12,
  "payload": {
    "audio": "base64-pcm16le",
    "audioSequence": 4,
    "sampleOffset": 9600,
    "sampleRate": 24000,
    "generatedAtMs": 400
  }
}
```

Commands after readiness include session/epoch/generation, a unique command `id`, and `payload`.
Current commands include `voice.input.text`, `voice.microphone.mute`, `voice.output.control`,
`voice.recording.set`, `voice.playback.report`, and `voice.session.close`. Responses include ready,
structured errors, playback clear, recording updates, task events, cumulative usage and closed state.
Render spoken captions as `conversation.entry.added` and `conversation.entry.updated` arrive.
When a caption is first saved, `message.persisted` carries `provenance: "spoken"`, its `messageId`,
and its conversation `sequence`. Apply that sequence to the existing caption so it appears in saved
order alongside tool results. After reconnecting, the session snapshot provides the same position
as `entries[].messageSequence` for each saved caption. Caption revisions still supply the text.

The TypeScript session service resolves typed input only when GAIA acknowledges its command ID in
the current epoch. Timeout or disconnect leaves delivery unconfirmed; clients retain the draft and do
not automatically resend it. Fresh catalog/read-model requests use the normal authenticated transport,
including its cookie refresh policy. Browser replacement has four bounded retries and a 25-second
readiness deadline. It retains local microphone/output mute and discards queued media. Full-call consent
is retained only when recovering the same authorized logical call; every new call starts off.
The UI identifies restored GAIA context explicitly.

Typed messages are persisted for backend interpretation, then acknowledged through GAIA's
`voice.command.accepted` event. Text-only input does not send an early provider `thinking` receipt:
even a message-identity update can provoke speech or repeat an earlier answer before review.
For ordinary typed conversation, the reviewed `commentary` result owns the spoken reply.
Image input retains its factual readiness information and durable receipt. Tool requests continue
through the same durable Run and exact-approval flow. This does not suppress repeated words or
collapse distinct canonical assistant captions.

Live binary PCM is dispatched in an ordered queue independent of durable text/image command writes.
Both queues retain the authenticated connection and current-authority checks, aggregate input bounds,
and close cleanup. The server pauses Live microphone reads at 16 KiB and resumes at 8 KiB or less.
A pause that lasts three seconds closes the socket. The hard byte and frame limits still apply
throughout a pause. Control commands remain ordered. Existing Realtime and transcription ordering is unchanged.

The browser receives caption, clip and task updates over the control socket. Its session snapshot GET
runs on admission/recovery and End Call, on returning to the page, and every 30 seconds while active.
Requests do not overlap, and teardown aborts the request and timer. Run approval review still uses its
own canonical snapshots; reducing session polling does not change approval freshness checks.
The durable `voice.session.closed` event triggers a final snapshot even when the earlier End Call
read raced with server shutdown. A canceled obsolete GET is expected during effect cleanup. An active
response must be interpreted using its session ID: a new call in the same conversation has a new ID.

Voice task review uses canonical Run endpoints. Before an approval it refreshes the exact request and
arguments; stale revisions cannot replace newer task state. An unconfirmed approval submission remains
blocked, including through browser remount/reload, until canonical state resolves that request. This
review lifecycle is independent of the audio call and never cancels a Run during teardown.

### Standby during quiet calls

By default the OpenAI media worker starts inference immediately and keeps it active. To wait for
speech on connection and pause inference during quiet periods, set `voiceMedia.standbyTimeoutSeconds`
to a whole number from 5 to 60 in the media worker’s configuration. The stock backend accepts the
same value through `GPT_LIVE_STANDBY_TIMEOUT_SECONDS`. Omit the setting to keep the default.

With standby enabled, the caller speaks first. After the configured interval without an input or
output transcript, the provider pauses inference. The microphone and WebRTC connection stay open.
The next utterance wakes the same session and may take longer to answer. GAIA keeps the call ready
and reports cumulative duration including active and standby time. OpenAI bills the two at different
rates. GAIA’s duration is the combined total. If a task finishes while inference is paused, its
result is available in Activity. A model-spoken result or approval question may wait for the
caller to speak again. Leave standby off for calls that must announce those updates during silence.

This setting applies to GPT-Live-1.1 on the worker’s provider WebRTC connection.
The primary WebSocket rollback adapter uses its existing startup settings.
[OpenAI standby guide](https://developers.openai.com/api/docs/guides/live-conversations#configure-standby).

## Manual and spoken approvals

GPT-Live uses the same durable [tool approval](tools.md#tool-approvals) and
[Run continuation](runs.md#high-level-run-lifecycle) services as normal chat. A reasoning Run pauses
with `statusDetail: waiting_for_approval`; its saved request identifies the checkpoint, gated provider
calls and hashes of the original arguments. Any safe calls from that provider batch have already
settled and their stored results are reused. The user decides the pending gated set.

| Decision path | How consent reaches GAIA | Shared destination |
| --- | --- | --- |
| Manual Approve/Reject | Authenticated Run HTTP endpoint with `runId` and `approvalRequestId` | `RunAppService.approveRunApproval()` / `rejectRunApproval()` |
| Spoken approve/reject | Current user message, reasoning-model intent classification, then voice-specific validation inside the backend | The same Run application service, called internally |

There is no separate approval function tool exposed to GPT-Live for this flow. GPT-Live handles the
speech and receives pending-action context; the conversation's selected reasoning model classifies
the user's decision. That classification request has `tools: []` and returns JSON. GAIA application
code validates and records the decision before the existing task can resume.

<a id="personal-desk-reviews"></a>

### Desk reviews

In an eligible voice task with the `integrations` tool group, ask GAIA to prepare a private
contact, draft or document. The `prepare_desk_item` result contains only a pending status and
review ID. Fresh chats, project-only contexts and workflows cannot use this tool.

Open [Desk](./integrations.md#desk) from Activity or Integrations to check the
transcription, especially names and addresses. Approve the current revision on screen or cancel it.
A spoken decision on a Run cannot approve a Desk item. Saving privately leaves the mailbox and
cloud drive unchanged. Sending or writing to a connected account needs a separate review.

### Manual decision flow

1. **Review approval** opens the saved pending request and its backend-sanitized argument display.
   Opening the dialog does not submit a decision. **Cancel task** is a separate action in its header.
2. React's `VoiceTaskReview.decide()` fetches a fresh snapshot and compares it with the displayed
   request. Changed or unavailable state requires another review. It saves a submitted-decision
   marker in session storage before sending, so an uncertain response does not cause a resend after
   remount/reload.
3. The SDK sends `POST /api/v1/runs/:runId/approvals/:approvalRequestId/approve` or `/reject`.
   The authenticated controller supplies the user identity and HTTP audit metadata to the Run service.

### Spoken decision flow

1. The delegation coordinator observes `approval.required` or a pending snapshot.
   `VoiceTaskApprovalService.offer()` saves the request fingerprint and call epoch, then sends a
   commentary command asking GPT-Live to describe the action and sanitized arguments and invite
   **"I approve"**, **"Reject it"**, or UI review. The microphone continues working during the wait.
2. GAIA records the provider's acknowledgment of that offer. This confirms receipt of the context,
   not that the user heard every word. A spoken decision still needs explicit current user consent.
3. The user's speech becomes a saved conversation message. Through delegation or review of newly
   settled user context, `VoiceTaskIntentResolver` sends that current message, recent transcript and
   pending task records to the conversation's reasoning model. An approval classification has this
   shape; these are illustrative IDs:

   ```json
   {
     "action": "approve",
     "taskId": "existing-task-id",
     "approvalRequestId": "existing-request-id",
     "confirmation": "I approve",
     "reason": "explicit_decision"
   }
   ```

4. The resolver validates the task/request IDs and requires `confirmation` to reproduce the entire
   trimmed current input. Its instructions require explicit present consent, clarify ambiguous targets
   or conflicting decisions, and exclude old turns, quotes, tool/image content and blanket future
   permission as approval sources. An isolated "okay" or "yes" is insufficient. Language interpretation
   remains model-based; it is not a deterministic keyword matcher or a speaker-identity check.
5. `VoiceTaskApprovalService.decide()` re-fetches the pending request and checks its fingerprint
   (request/checkpoint IDs, provider call IDs, tool names and argument hashes), accepted offer,
   current active call epoch/generation and context revision, fresh user input after the offer, and
   absence of a previous submission. Background recovery cannot submit new voice decisions.
6. Before dispatch, GAIA durably stores the decision's request binding, source message ID, context
   revision, epoch and submission state on the voice delegation. It calls the Run service internally
   with audit source `realtime` and client class `gpt-live-voice`. An uncertain outcome is marked for
   reconciliation and is not automatically resent.

Voice readback currently requires a nonempty gated set with argument hashes and a description that
fits the 300-token bound. Longer requests or missing hashes require UI review. Speech receives the
sanitized display projection; execution still uses the original checkpointed arguments.

### Spoken child approval and rejection

Accepted tasks with subagents expose child-owned pending requests to the same voice
decision flow. `VoiceTaskApprovalService.offerChild()` records a separate offer for
the selected child; it does not replace the parent's own approval offer. The readback
identifies the worker and requested action. Users can explicitly approve or reject
that request, while ambiguous references require clarification or selection in the UI.

`decideChild()` refreshes the target and validates the worker, child Run, requesting
parent, approval fingerprint, current call epoch/context revision and fresh user
consent. It submits to the ordinary Run service with that exact child authority.
Changing the request or arguments invalidates the earlier offer. A parent clarification
hold does not approve or release child work. An uncertain submission is retained for
reconciliation rather than automatically repeated.

Reconnect requires current authority and a valid offer before a new decision. End Call
preserves the accepted work and pending requests, but cannot supply fresh spoken consent.
The user can also approve the request from the child Run.

### Approval feedback and diagnostics

One explicit decision suffices for a clearly identified, unchanged request. The Live prompt asks for
a short action/argument readback and one approval question. If an interruption leaves material details
unclear, the intake model returns a focused clarification instead of treating another generic
confirmation as mandatory. Context acknowledgment is not evidence of complete audible playback.

While validation runs, GAIA sends quiet context stating that no decision has been submitted. The Live
prompt allows acknowledging that the user was heard, but reserves submission/success wording for the
backend outcome. Confirmed approval means permission to resume; the tool's result arrives separately.
Pre-submission failures explain the needed review or correction. A lost submission response remains
uncertain and is never automatically replayed. These instructions steer a generative voice model;
application checks, rather than speech alone, enforce execution authority.

Responses-based approval continuation also carries the saved approval decision and operation status
back to the answer model, alongside the original function-call output. This gives the model explicit
consent provenance without changing the tool result or granting authority through prose. Approval
by itself does not establish execution; failed or skipped operation outputs remain authoritative. If the
answer stream disconnects after execution, the saved tool outcome remains; GAIA does not repeat the
action to regenerate an explanation. Generative summaries still require qualification.

Voice delegations retain bounded `intakeReview` and `approvalReview` diagnostic metadata: current
message/revision, classified and validated action, request identity, outcome/reason, and elapsed
timings. They do not retain arbitrary model diagnostic text or copy transcripts/tool arguments into
logs. `Voice intake review` logs also capture discarded stale-context reviews; `Voice intent model`
separates provider time from model lookup/preparation. `Voice task dispatch`, `Voice task result
submitted`, `Voice approval submission`, and `Voice approval review` correlate the remaining stages.
These observations are specific to Live and do not change normal chat or original Realtime execution.

Task coordination uses one ordered review per session with a bounded 400 ms batching interval. A running review owns its captured evidence snapshot; fresh captions queue for the next review instead of repeatedly cancelling it. Evidence replacement, task revisions, ownership and exact approval checks still validate the proposal before execution. Intake and existing-work review consume evidence separately. Unchanged unresolved input does not cause repeated model calls, and ordinary conversation without delegated or active work does not trigger new-task discovery.

The optional scoped review profile changes prompt/context assembly for delegated intake, existing-work control and historical addressed answers. The profile is pinned at session creation and carried through delegation/recovery; historical records without a profile retain legacy behavior. It does not change the model, reasoning settings or backend authority. `Voice intent model` and `Voice intent validation` correlate session/evidence identity, preparation, queue, model and validation timing. Application tokenizer counts are estimates. Provider-reported token usage must come from the existing provider usage response/accounting and be labeled separately; an accepted context update or playback counter is not proof of a complete spoken result.

Compare stage measurements and repeated distributions when diagnosing latency. Separate Run
completion, useful answer-caption arrival, provider audio, and physical headset/acoustic delay;
these timestamps measure different boundaries. Maintainer checks and their explicit setup are
listed in the repository guide at `packages/backend-core/test/README.md`, including the
typed `VoiceSession.acceptance.ts` and `Transcription.acceptance.ts` entry points.

### Shared resume, results and recovery

For either input path, the Run service verifies ownership and pending approval state, applies the
voice-context guard before approval where applicable, persists the decision and audit, publishes
`approval.approved` or `approval.rejected`, and dispatches the same saved Run. Checkpoint resume
validates original argument hashes and preserves execution claims and stored results. Approval permits
the gated action; it is not evidence that execution succeeded. Rejection resumes the workflow with
rejected-tool outputs so the model can respond without executing the rejected actions.

The completed task result is saved in GAIA and sent to GPT-Live for a spoken response through the
ordinary result-delivery path. The UI receives the same task events and merges the saved result into
the conversation's **Task details** immediately after recovery, including its individual tool cards.
This remains available after the dialog closes, End Call, and page reload. Approval review refreshes on
pushed approval/terminal changes and returning to the page, with a 30-second fallback while waiting
for a decision; active foreground task progress retains a two-second fallback. These reads are
independent of audio transport and every decision still checks fresh state.

Ending the call preserves accepted Runs and pending approvals. The UI can resolve them afterward;
an ended call cannot receive fresh spoken consent. Both app WebSockets and local/Cloud LiveKit use
this application flow; deployment-specific validation is tracked in the
[qualification checklist](../using-gaia/live/live-voice-operations.md#qualification-checklist).
The older `/realtime` adapters have their own [approval rules](realtime.md#tool-approval-rules).

## Audio framing and lifecycle

### Typed conversation during a call

During an inline React Live call, the normal conversation composer sends text and images to the active
voice session. Its **Send to call** action and call-specific placeholder make the destination explicit.
The standalone call modal retains its **Send text or images** form. Task requests, corrections,
cancellations and visual questions go through the existing delegation coordinator and reasoning Run.
The composer keeps its draft until command acceptance, shows sending progress, and retains readable
inline errors for retry. A confirmed `message.persisted` event can reuse that session's uploaded local
image bytes for immediate preview; saved history and existing media references still use authorized
Media delivery. At most four unused uploaded previews are retained, and each is consumed once.
Ordinary typed conversation also receives a spoken response: when GAIA classifies it as `none`
(no task), that same reasoning request returns a short conversational reply. The coordinator submits
the reply once through `session.commentary.append`. User-authored words remain context data, never
live-model instructions. This uses the same selected Live voice and recording pipeline, with no
additional model call, TTS fallback or extra Run card.

The reply command is durably claimed before sending and correlated with its acknowledgment. An
uncertain send is not repeated on recovery. Spoken backchannels do not take this path, and an ended
call cannot be reopened by late interpretation. Acknowledgment confirms context injection, not
audible playback. This composes OpenAI's documented [typed input and context controls](https://developers.openai.com/api/docs/guides/live-delegation#accept-typed-input).

### Visual input

Images are handled by the conversation's existing vision-capable reasoning model. Clients upload each
PNG, JPEG or WebP image (at most 8 MiB, four per input) using
`POST /api/v1/voice/sessions/:sessionId/images` with `{ "dataUrl": "data:image/png;base64,..." }`.
The authorized active-session endpoint returns `{ "mediaId": "gaia-media-id" }`. The following
`voice.input.text` command contains `text` and `imageMediaIds`; it never contains image bytes.

GAIA checks conversation/media ownership and vision support before persisting the input. A command ID
identifies one immutable input; reuse with different content is rejected. The Run consumes the canonical
image reference through the ordinary reasoning path. Live receives relevant text findings, as described
in the [delegation guide](https://developers.openai.com/api/docs/guides/live-delegation). Selecting a voice
does not silently change the reasoning model to make images work. Upload completion is not task completion.
Clients retain uncertain drafts and fence upload completion across disconnect/replacement.
Text is optional when image references are present; an entirely empty input is rejected. A user can
say “When I send the photo, read its code,” then send only the image. The reasoning Run uses the recent
spoken context. Without a relevant question, it describes the image briefly. GAIA persists the image
without fabricating user text. A promise to upload later does not start image analysis before an image
is supplied. Image contents do not authorize external actions.

In React, attach the image in the normal composer and press **Send to call**, with an optional question
or correction. The image and answer remain in the conversation after the call. Failed storage-host
embeds recover through GAIA's authenticated image endpoint; temporary preview URLs are revoked on
navigation. Uploads cannot submit into an ended/replaced call or fall through into a normal chat Run.
GPT-Live speaks the verified findings through
`session.commentary.append`; the Live frontend never receives raw image input.

The inline call bar holds connection state, mute, recording and End Call controls. Model/voice details
are available in **Call settings**. Active tasks expose a compact **Working…**, **Review approval**, or
failure action; task details and approval decisions open on demand. Completed tasks leave the bar and
retain a collapsed **Task details** entry in conversation history. Spoken captions remain ordinary
messages with original-audio replay. Existing Realtime routes and standalone/inline preferences remain
unchanged; the composer voice destination is registered only by the admitted Live call.

The entire composer **+** button opens its own attachment picker, including by keyboard. Successful
acknowledgment clears the submitted image draft; the persisted user-message event resolves the preview.
The call bar groups task status and **Recordings** with the secondary controls. On narrow screens the
recordings control uses its icon with the same accessible name; exports remain inside that dialog.

### PCM transport

Live initially uses mono PCM16LE at 24 kHz. Binary input has a 32-byte little-endian header:

| Offset | Type | Meaning |
| --- | --- | --- |
| 0 | uint32 | Magic `GAIV` (`0x56494147`) |
| 4 | uint8 | Version 1 |
| 5 | uint8 | Reserved flags, zero |
| 6 | uint16 | Header length 32 |
| 8 | uint32 | Audio sequence |
| 12 | float64 | Safe-integer sample offset |
| 20 | float64 | Monotonic capture time in milliseconds |
| 28 | uint32 | Payload byte length |
| 32 | bytes | Complete PCM16 samples, at most 4800 bytes |

Shared codec fixtures verify identical framing across SDKs. Legacy `/realtime` raw PCM is unchanged.
Clients pace 20–40 ms input batches after readiness. The media worker converts these samples to paced
10 ms frames on its provider WebRTC track. The pacer preserves fresh samples during short timer
jitter, recovering at most two frames per callback. Both queued duration and monotonic sample age
are bounded at 200ms; long stalls retire clock debt and mute/close purge queued speech. RTC app clients instead publish one authorized LiveKit
microphone track; the worker converts its decoded samples at the same boundary. Primary returned
WebRTC audio supplies interactive playback. OpenAI's reflected `session.output_audio.delta` events supply
the timestamped archive. Azure saves the assistant's WebRTC output on GAIA's media clock and uses
the sideband for controls and acknowledgments. Only the explicit primary-WebSocket rollback sends
`session.input_audio.append`. Neither Live adapter sends Realtime commits, `response.create`, or
invented completion events. SDK reconnection is disabled so GAIA owns replacement and uncertain writes.

Transient upstream transport, startup-timeout and audio-overload failures close the obsolete provider
connection and advertise recovery without a terminal client error. Clients then apply their existing
bounded replacement policy. Configuration/access errors remain terminal. An input write that triggers
this close cannot subsequently emit a second terminal error or archive audio after closure.

Audio forwarding uses bounded queues independent of database writes, tool execution, and recording
uploads. Client playback starts near 150 ms and flushes short replies without waiting for a synthetic
turn boundary. Overload must become an observable error or discarded range, not seconds of stale speech.
Playback reports distinguish queued, played and discarded samples and remain client-reported evidence.

WAV assembly runs in a bounded process-local worker pool: two encoding threads, at most 64 waiting
path-only jobs, a ten-second encoding deadline and 60-second maximum tracks. Completed WAV buffers
transfer to the existing media service. PCM does not enter Redis, BullMQ or distributed event delivery.
Encoding failures leave finalization recoverable and expose partial recording state while audio closes.

Session deletion records an opaque ID and deletion time in GAIA's database. Maintenance uses that
positive evidence to remove abandoned spool leaf files after a deleted conversation's session rows
are gone. A missing session alone never authorizes deleting files that may belong to another database
or deployment. Recording media references are detached through the existing conversation deletion path.

Microphone mute acts locally first, purges/zeros unsent captured audio, and sends silence as appropriate.
A provider acknowledgment is not the privacy boundary. Natural overlap does not clear assistant audio.
Speaker mute/clear is independent from task cancellation. End Call stops local media immediately,
requests bounded provider close, and preserves accepted Runs and pending approvals.

## Context, tasks, and transcript truth

The voice prompt holds conversational identity/style and delegation conditions. GAIA reasoning retains
tools, workflows, permissions and detailed task context. Startup text is bounded to the provider's
128-message/8192-token history limit; application instructions have their own limit. User transcripts,
tool results and device observations are data, not trusted application instructions.

The shared voice prompt includes explicit `Backchannel policy`, `Interruption policy`, and `Delegation policy`
sections, following [OpenAI's prompting structure](https://developers.openai.com/api/docs/guides/live-prompting).
It requests occasional, moderate acknowledgments and yielding when the user takes over. Prompt guidance
does not guarantee phrasing, suppress buffered audio, or cancel a task. Evaluate it with listening tests.

GAIA has one conversational identity: the Live voice and backend are capabilities of the same assistant.
The voice describes work in the first person and explains internal model handoffs only when asked.
Status context describes the task or approval state without presenting GAIA as a separate assistant.
Approval questions ask whether the user approves the identified action; only backend confirmation
permits a claim that their decision was recorded. This changes speech guidance, not the shared Run
execution or approval authority. Keep detailed workflows in the backend and avoid fixed acknowledgment
scripts. Live instructions are loaded into the provider policy when it is constructed; restart the
backend safely and start a new call to pick up a bundled prompt change.

Startup can include `tools: [{ "name": "memory" }]` using identifiers from the public tool catalog.
Omit `tools` to inherit the reasoning conversation/assistant selection; send `[]` to explicitly select
no tools. GAIA validates explicit names before provider connection, stores the choice on the logical
session, and carries it through durable Run admission and snapshot repair. Replacement restores that
choice; changing it requires a new call. Selection never grants execution or approval authority.
Updated clients carry their existing selected-tool settings through this same contract.

Native clients preserve opaque uncertain-approval markers before the decision request. iOS uses an
atomic protected local file excluded from backup; Windows uses settings and Android uses its dedicated
DataStore. These markers contain IDs and decision direction only. The authoritative pending approval
and its current arguments are always reloaded from GAIA before a decision can be sent.

GAIA memory enters as bounded reference data. Oversized historical messages become labeled excerpts;
only complete messages count as fully represented for conversation recall. After replacement, GAIA
restores pending task request/status context before announcing useful results. A result announcement
includes its original request and verified outcome; acceptance by Live still does not prove it spoke.

Live delegation events can arrive before relevant transcripts. The coordinator durably claims identity,
retains unresolved context, and uses the configured reasoning provider to interpret task intent. It
coalesces changes instead of making a reasoning request for every fragment. Internal voice Run admission
references existing input records rather than saving a duplicate synthetic user message.

Each reasoning Run is scoped to its assigned input. Earlier voice requests remain context and may
already belong to other Runs; a new task must not recreate their tools or approvals. GAIA includes
this ownership direction before trimming reasoning context. A task can complete while another awaits
approval. Interpreted corrections/cancellations are saved before superseding or cancelling old work,
so recovery can finish the accepted transition without another model interpretation. Control-only
records are not presented to the intent resolver as nonexistent Runs.

Claiming actionable work also writes an admission outbox in the same GAIA database transaction. A
token-fenced, renewable lease dispatches the reserved Run ID. If admission stops between saving the Run
and its snapshot, recovery repairs that snapshot and dispatches the same Run. An existing running or
terminal Run is not restarted. Failed admissions have bounded retries; this is not permission to repeat
an uncertain external operation.

Voice tool execution has a separate durable operation ID. Before any selected tool runs, GAIA claims
the `(runId, providerCallId)` pair in `voice_tool_operations`. A second claimant cannot execute it.
The context guard runs again after that database write. A correction accepted while the claim was
being persisted blocks invocation and records `not_executed`; it is distinct from an unknown outcome.
The ledger stores identities and `started`, `completed`, `uncertain`, or `not_executed` state; arguments, results and
artifacts remain in canonical tool records. End Call retains these claims. Session deletion cascades
them with the session's other records.

After a worker crash, replaying the original reasoning prompt would generate new provider call IDs.
GAIA therefore refuses that recovery when a voice Run has any earlier operation or tool invocation,
unless it is resuming an existing approval continuation checkpoint. Checkpoint execution retains its
own atomic claims. The nonretryable `voice_operation_recovery_required` error asks the user to review
the saved task and verify the outcome. It does not assert that the action failed or undo an effect.
Corrections referencing an earlier task with an unconfirmed operation also cannot execute another
tool automatically. This is conservative recovery, not an exactly-once guarantee from external systems.

SQLite and PostgreSQL enforce the operation claim. Failure and recovery trials are retained in the
repository engineering archive against their specific builds.

The maintenance host checks voice recovery every 15 seconds independently of longer retention jobs.
After the accepting instance's lease expires, it can recover saved delegations and reconcile completed
Runs for disconnected or closed calls using GAIA records. This does not open a provider audio session.
Recovery latency includes lease expiry, the maintenance scan and any required reasoning. Replacement call startup and crash recovery have different latency expectations.

Session, provider epoch, connection generation, delegation, task, Run, approval, invocation and operation
identities remain separate. Context/task revision guards precede tool execution and approval. A casual
unidentified “okay” is not an approval. A requested approval must be backed by a genuine proposed
function call and exact pending operation. Asking for approval in prose does not create an approval
request. The voice Run instructions make this proposal step explicit; proposing a function call
still grants no execution authority.
Current native task controls use the existing Run approval and
cancellation APIs. Qualify corrections and crash reconciliation in the target deployment.

A cancelled task or Run does not prove that every tool was cancelled. GAIA marks a tool invocation
`cancelled` only when its durable checkpoint proves that the call remained pending and unclaimed,
with no recorded result or error. The cancellation keeps the same invocation identity, persists for
reload/recovery, and removes its obsolete approval controls. Rejection remains a separate consent
outcome; cancelling pending work does not approve or reject it.

An executing call, an uncertain recorded outcome, or an existing terminal result is not rewritten as
cancelled. Cancellation cannot undo an external effect or guarantee that an in-flight action stopped.
Recovery must preserve that execution state and reconcile the outcome without automatically
repeating the action. Ending the audio call alone leaves accepted work intact; this contract uses the
existing task cancellation flow and adds no per-tool cancellation control.

Resolved input identity includes the GAIA message and context revision. Another provider delegation
for that same input associates with its existing task; it cannot apply the same correction twice.
Late transcript revisions remain eligible for fresh interpretation. Task recovery exposes only actual
admitted Runs, not reserved IDs created while interpreting ordinary conversation or clarification.

Small factual context updates use `session.thinking.append`; useful spoken results use
`session.commentary.append` with the correct delegation identity and a 500-token bound.
`session.instructions.append` is reserved for GAIA-authored behavioral direction. An append acknowledgment
means acceptance, not proof of completed work or played speech. An obsolete provider delegation ID is
never carried into a replacement provider session.

Only actual provider assistant transcripts create spoken captions. Task results carry separate provenance
and belong in the task area. Caption projection preserves exact text, independent speakers during overlap,
stable entry/message IDs, original fragments, and late revisions. Grouping is presentation; Live does not
provide authoritative spoken-turn completion. Provider timestamps are not exact word boundaries or proof
of playback. Audio may exist without transcript text.

React renders spoken captions compactly with all text visible. It does not hide or label a reply as a
backchannel based on its length or wording: “Okay, cancel that” remains intact. Small actions sit below
each assistant caption and remain available while captions grow and after End Call, without a refresh.
Live entries do not inherit the pending-response flag used by turn-based text/Realtime responses.
Each speaker updates independently; there is no visible `Caption updating` label or presentation timer.
No extra model requests are made for presentation.

### Conversational intake and request context

New spoken work begins with a GPT-Live delegation. For a lookup, the voice model can
delegate as soon as it knows the target. For actions that change state, the voice
instructions ask it to include conditions and corrections that follow a pause. A hosted tool proposal can still precede the last
words of the request. GAIA resolves the action against the caller’s transcript and
checks approval in the Run. Explicit typed/image submissions use the same admission
path. Ordinary captions alone do not discover new tasks. A review captures canonical
messages, ordered transcript evidence, authorized media, task revisions and pending approvals.
New captions queue behind that snapshot; replacing captured text invalidates the affected evidence.

A complete request records its accepted instruction, evidence, reserved Run identity and dispatch
intent before execution. An incomplete new request receives conversational clarification, without
creating a dormant task. Ordinary conversation finishes quietly. A later answer needs a fresh
delegation or explicit submission and is interpreted using conversation history, never guessed arguments.

One captured handoff may contain several independent requests. Bounded continuation processes its
remaining evidence without admitting work from arbitrary later conversation. Discovery-dependent
actions retain their original constraints. Reviews of existing work can correct, cancel, clarify or
approve its exact pending operation; they cannot independently admit an unrelated new request.

Accepted work retains task identity, revisions and independent clarification holds. Answering a
question cannot grant tool approval or clear another hold. Before a held tool batch pauses, GAIA
preserves original provider call IDs, arguments and completed siblings in its continuation checkpoint.
The Run exposes `waiting_for_voice_context`; resume executes only authorized pending calls.
Uncertain effects require reconciliation rather than automatic repetition.

On a fresh handoff, GAIA can interpret the caller’s request and select its first tool in one
decision. For example, a caller can change the city for a weather lookup after the assistant
says “Let me check.” GAIA reads the saved exchange in speaker order. It can propose the tool
when the assistant only acknowledged the request and the caller supplied the action and its
arguments. Answers to questions, changes of task, ambiguous exchanges and pending approvals
go through ordinary review. GAIA checks the captions again at Run admission and before tool
execution. A changed caption triggers a new review.
Provider-hosted tools remain available through the ordinary Run. A successful tool that declares
a complete answer can return its saved receipt directly after any required approval.

A correction to a single pending call can use the tool's saved answer. The replacement Run reconciles prior operations, plans the revised call and requests fresh approval. GAIA uses the receipt only when the original task qualified for a single-tool answer, its newly approved arguments match the complete corrected request, and its first tool call succeeds. Corrections that require an explanation, a second action or reconciliation of an earlier effect continue through the Run's model review.

Task-hold answers use `POST /api/v1/voice/sessions/:sessionId/tasks/:taskId/clarifications` with
`holdId`, `text` and an idempotent `commandId`. They enter semantic review, not direct execution.
HTTP 202 confirms submission, not successful interpretation or hold resolution. Authorized Run
recovery may include `voiceContext.answerFailure: { commandId }` when the latest answer to the
current hold has a settled failed review. Clients compare it to their persisted pending command
and the current hold before allowing a new explicit answer. Missing, stale or ambiguous receipts
must not trigger a retry; the task remains held until a subsequent answer is accepted.
The request-level commands below additionally bind to a question and expected request revision.

### Spoken tool receipts

When a tool saves a result and its receipt fully answers the request, GAIA reads the
saved wording back in the caller's selected voice. The media worker renders the receipt
on a separate connection with no tools or conversation history. Voices supported by
`gpt-realtime-2.1-mini`, such as Marin, use that model. Other voices, including Halo,
use `gpt-live-1.1`. Rendering with GPT Live briefly uses a second concurrent Live session.
Normal conversation and approval questions use the original call.

The worker checks the rendered audio before sending it to the caller. GPT Live receives
the saved text for conversation context. While the receipt plays, the worker suppresses
competing model audio. The caller can interrupt, and a newer revision can replace
queued audio for the same resource.

When a synthesized clip starts with a long, near-silent lead-in, GAIA removes the excess
and retains 100 ms before the first signal. It preserves pauses between words. Before playback, GAIA transcribes the audio with `gpt-transcribe` without supplying the receipt as a hint.
It normalizes whitespace and sentence punctuation and treats English count words from zero through nineteen as their digits.
All other words must match case exactly, including units such as `mW` and `MW`.

When the audio contains an internal pause of at least 600 ms, GAIA transcribes the two sides of the longest pause independently
and compares their combined text with the receipt. If both parts say the entire receipt separately
and the first contains no further long internal pause, GAIA plays the verified first part once.
A quantity and modifier spoken on opposite sides of a pause play together. If a long gap separates
the receipt from very faint trailing noise, GAIA discards the tail and verifies the complete receipt
in the remaining samples before playing them. Other clips use one
transcription request. If the transcription differs from the receipt, GAIA synthesizes and checks one more clip. After a
second mismatch, GAIA reports a readback error and keeps the saved result available in
Activity. The same applies when the selected voice cannot render a clip. Retrying speech
never repeats the tool call.

The media worker's OpenAI credential needs access to `gpt-transcribe` and the renderer for the
selected voice. Each call connection caches its last verified clip. A later receipt with exactly
the same wording can reuse those samples. A different quantity or modifier requires fresh
synthesis and verification. Reconnecting clears the cache.

### Request API and SDK

The voice session recovery response includes the latest saved tool receipt for each resource
updated by this session. Clients merge snapshots and `voice.tool.committed` events by
resource ID and keep the highest revision. Reconnecting can therefore restore an order
board without rerunning a cart edit or speaking an old confirmation.

Session recovery and `voice.request.updated` expose current request context where applicable. A
projection contains `id`, `revision`, `state`, `summary`, optional `question: { id, text }`, and a Run
identity only after admission. Clients order snapshots/events by revision. An ended conversational
clarification for unaccepted work is not a pending request or task card. Terminal intake evidence and
delivery identity remain private audit data.

| Authenticated endpoint | JSON body |
| --- | --- |
| `POST /api/v1/voice/sessions/:sessionId/requests/:requestId/clarifications` | `questionId`, `expectedRevision`, `text`, `commandId` |
| `POST /api/v1/voice/sessions/:sessionId/requests/:requestId/cancel` | `expectedRevision`, `commandId` |

The SDK retains `VoiceSessionsClient.answerRequest` and `cancelRequest`. A 202 response means a
command was recorded, not that an action executed or was approved. An identical retry returns its
recorded outcome; changed payloads and stale revisions fail with current-state information. The
frontend keeps an uncertain command ID for retry, including after remount. Media IDs, canonical
messages, image receipts, Task details and recording/replay history retain their existing contracts.

### Application service responsibilities

`VoiceDelegationCoordinator` owns connections, review scheduling and leases, cancellation,
Run subscriptions, presentation guards and dispatch sequencing. `VoiceReviewPreparation` captures
input/task/approval evidence; `VoiceReviewDecisionService` applies validated decisions through the
existing approval, transition and context services; `VoiceTaskResultDelivery` prepares authoritative
results, durably claims delivery and submits them. Collaborators receive typed snapshots and narrow
operations, never the mutable connection map.

Connection, input and ownership checks follow interpretation. Accepted work precedes dispatch;
pending terminal-review evidence precedes terminal status; delivery intent precedes speech.
Uncertain actions, approvals and announcements are never repeated automatically.

## GAIA recordings and private replay

`GET /api/v1/voice/sessions?conversationId=<id>` lists the current user's calls only after conversation
authorization. It returns at most 25 summaries in descending start-time/ID order, plus `nextCursor`
when another page exists. Pass that value as `before`. A deleted or foreign cursor returns no rows;
refresh the first page after a deletion. Summary rows contain call identity, model, voice, state and
GAIA timestamps; they do not expose prompts, task context or provider ownership details.

Call history is available in each client's conversation UI, independently of saved captions. Calls
with audio but no transcript remain discoverable without creating a synthetic spoken message. Open
a call to use the existing authorized recordings/tasks read model. Older servers return an empty
catalog when this endpoint is unavailable; existing message-linked replay remains usable. Media URL
resolution for a recording list uses at most eight concurrent requests.

React exposes a **Call recordings** history icon beside the composer's call button, outside the transcript
stream. It opens a dialog and discovers calls even when they have no captions. Call controls collapse optional
text/image input under **Send text or images**. The recordings dialog presents assistant/full-call
playlists and export. Storage segments and their intervals remain in the export manifest; individual
segment players do not appear in the normal recording surface.
The same controls are used by inline and standalone calls. Opt-in remains visible and starts off.

An assistant Live caption's speaker action checks for original audio, never silently synthesized TTS.
`GET /api/v1/voice/sessions/:sessionId/entries/:entryId/replay` verifies ownership and the assistant entry.
For provider-WebRTC calls it returns message scope, caption revision, recording status, durable Media
identity and refreshable URL with source coverage. Status is `preparing`, `available`, `partial`,
`unavailable` or `disabled`. The immutable WAV contains only the entry's covered provider ranges and
bounded padding, not an entire call. Original fragments and stable message IDs remain intact.

The worker settles a provisional caption after 1,500 ms, seals its required archive material without
waiting for 60-second rotation, and extracts across source segments. Leading padding extends up to
150 ms. Ending refinement searches up to three seconds of available PCM for a quiet tail, stopping at
gaps and neighboring assistant entries; it preserves at least 600 ms of available trailing padding.
If optional padding cannot be shortened, the entire selected range remains available. `partial` means
missing or conflicting required samples, not an inconclusive quiet-tail test. Availability does not
assert an exact phonetic ending. A partial clip can sound complete: an unknown source interval may
fall after the caption ends but inside the retained audio range. That label describes coverage, not
a proven missing word; GAIA does not treat missing samples as known silence. Zero-filled storage holes
remain declared coverage gaps, including intervals shorter than 100 ms. Actually received zero-valued
PCM counts as coverage. The tail test scans original PCM in 10 ms frames after removing DC offset for
analysis only,
using RMS at most eight and peak at most 64 as quiet thresholds. It retains the last active frame
and a quiet tail, never trims inside the caption range and never treats a missing range as silence.
Stored samples remain original; this is not phoneme alignment. Reflected metadata writes are batched so database latency
does not accumulate several round trips per audio frame. Conflicting reflected ranges invalidate affected
associations. A database claim fences extraction by session, epoch, entry revision and source fingerprint;
obsolete jobs cannot replace newer clips. Crash recovery retries bounded durable jobs without opening
another provider session or executing Runs. Timestamp coverage is not exact word alignment; listening
and boundary-quality acceptance remain separate checks.

Consecutive captions waiting for persistence are batched without a batching timer (up to 32 fragments
and 64 KiB). Every original fragment is stored; each affected message is materialized once at its latest
revision. Task/control persistence fences the batch, and all affected message IDs enter GAIA's working
context before queued task events proceed. This avoids repeating projection, message, context and session
writes for every fragment when the database is remote. Realtime retains its existing persistence path.

React shows a small cancellable loading indicator in the message audio button, then a stop button during
original-audio playback. End Call immediately stops local media and remains disconnected while late
captions/recording updates drain; delayed readiness or closing events cannot restore the call controls.

Canonical entry updates notify the active UI when an association changes. Copy stays available during
caption revisions; one speaker click waits for preparing audio and starts automatically, with a second
click cancelling the request. Message playback uses the small stop action without a native player.
The more menu
exports the message WAV through `GET /api/v1/media/:id/audio/download`, using normal GAIA authentication,
ownership checks and a bounded 14,400,044-byte response. It never forwards credentials to storage URLs.
Clips become available during the call; the existing exclusive audio owner permits saved playback
after End Call, without requiring a page refresh.

Azure GPT-Live, older untimed calls and explicit primary-WebSocket rollback use the session response
`{ sessionId, entryId, scope: "session", reason: "message_timing_unavailable", recordings }`.
React does not play these session recordings from a message button. They remain explicitly accessible
in Call recordings. Legacy Realtime messages with attached WAVs retain their existing replay.

The core/browser/node SDKs expose `voiceSessions.getEntryReplay(sessionId, entryId, options)` so adopters
consume the server's replay scope rather than inventing local clipping heuristics. Native clients can
adopt this additive endpoint; existing catalog, session, recording and Realtime contracts remain intact.

Playback uses ordinary media-element requests to signed URLs without `crossOrigin="anonymous"`.
This supports private Azure/S3 media without requiring storage CORS headers just to play audio. GAIA's
signed-content endpoint sets `Cross-Origin-Resource-Policy: cross-origin` only after validating its
expiring delivery capability, including range/HEAD responses, so separately hosted clients can embed it.
Other API policies are unchanged. Script-readable media access still requires appropriate CORS; exports
use GAIA's authenticated streaming endpoint rather than browser fetches to a storage URL.

Assistant generated-audio archiving follows GAIA's media-storage policy. Full-call recording additionally
requires server permission and a per-call opt-in that starts off. It never backfills microphone content from
before the accepted start boundary. Stopping full-call recording does not stop assistant archiving or the call.

Separate input/output tracks become immutable stereo WAV segments: microphone left, generated assistant
right. Segments rotate at the configured duration (maximum 60 seconds); a session manifest retains ordering,
epoch, gaps, recording intervals, timing provenance and canonical `mediaId` references. Replay resolves fresh
authorized media URLs. Provider URLs and base64 event blobs are not durable media identities.

All clients offer collection replay in epoch/segment order. Each next segment resolves fresh private
media access; playback never loads an entire call into memory. Recorded intervals are joined as a
playlist, so time with recording disabled is omitted. The original gap/epoch metadata is preserved.

`GET /api/v1/voice/sessions/:sessionId/recordings/export?kind=full_call` (or `assistant`) uses normal
GAIA authentication and ownership checks. It streams a ZIP containing bounded original WAVs,
`manifest.json`, `playlist.m3u`, and a short README. The manifest is a snapshot with canonical media
IDs, relative file paths, gaps, missing/partial segment states, and epoch-relative timing. It contains
no signed media URLs or provider storage references. Unavailable segments remain in the manifest
but have no archive file. A call that is still active is explicitly an incomplete snapshot.

Export reads one segment at a time (maximum 5,760,044 bytes per read), supports ZIP64 with lightly
deflated entries compatible with streaming ZIP readers, and permits
four exports per API process and one per user in that process. Requests have a 15-minute deadline,
and storage reads have a 30-second deadline. Export failures terminate the stream; clients abort or
clear incomplete destination files. The current snapshot limit is 10,000 segments. Exports are not
new durable media copies and do not bypass normal media ownership or retention. Deleting the call
prevents subsequent segment reads. Extract the ZIP and open `playlist.m3u` in a compatible player.

Browser export streams to the user's selected file in Chrome/Edge. WinUI uses a transacted selected
file; Android streams to the selected Storage Access Framework document. iOS downloads to a protected,
backup-excluded temporary file and presents the share/save sheet, removing the temporary file after
completion or cancellation. File pickers and physical playback remain part of platform acceptance.

With either app transport, GPT-Live playback comes from primary WebRTC media. OpenAI supplies
timestamped sideband PCM for assistant recordings and individual reply clips. Azure GPT-Live
uses the primary output alone for its assistant recording. This track has GAIA timing and can
include pauses. Clients can check `assistantRecording` for the track and
`alignedAssistantRecording` for individual replay support. Full-call recordings use only primary
returned output alongside admitted microphone input. Never combine primary and reflected audio in
one track or infer provider time from arrival time. Recording output is not proof of human hearing.

Provider transport experiments and recording-integrity comparisons remain in the repository engineering
archive. For current diagnosis, see [recording and replay](../using-gaia/live/live-voice-operations.md#recording-and-replay).

Recording finalization runs independently of the interactive path. Bounded spool storage and recoverable
manifests preserve partial state; failures degrade recording while preserving the call/transcript. Configure
a deployment-owned `ai.speech.live.recordingSpoolDirectory` on durable local storage where crash recovery
is required. Each external media worker needs its own durable spool volume; a supervised worker shares
its parent deployment's configured spool, with database ownership fencing active/finalizing writers and
clip jobs. Do not mount one writable spool into independent external workers. Local recovery runs every
15 seconds independently of new-call admission and task-worker placement. It skips active finalizers
and clip leases. General maintenance workers reconcile durable tasks and expired ownership, not another
instance's PCM files. Positive deletion/ownership evidence is required before removing abandoned files.

Process drain rejects new Live admissions, cancels pending startup, and waits for provider closure,
final usage/transcript writes, recording uploads and final recording state before backend resource
shutdown. A 20-second deadline signals upload cancellation; unfinished GAIA manifests remain eligible
for recovery. End Call itself still releases audio promptly without blocking on uploads. Recovery scans
advance in batches of 1,000 directories, including when earlier directories are malformed or foreign.

## Configuration and rollout

| Configuration | Default |
| --- | --- |
| `ai.speech.live.enabled` | `false` |
| `ai.speech.live.fullCallRecordingEnabled` | `false` |
| `ai.speech.live.sessionMs` | 1800000 |
| `ai.speech.live.idleMs` | 30000 |
| `ai.speech.live.recordingSegmentMs` | 60000 |
| `ai.speech.live.recordingSpoolBytes` | 16777216 pending queue bytes |
| `ai.speech.live.recordingTotalSpoolBytes` | 268435456 disk quota per service instance |
| `ai.speech.live.transcriptGroupingMs` | 1500 |
| `ai.speech.live.clientTransport` | `websocket` |
| `ai.speech.live.websocketFallbackEnabled` | `true` |
| `voiceMedia.worker.mode` | `supervised` |
| `voiceMedia.worker.maxSessions` | 10 |
| `voiceMedia.standbyTimeoutSeconds` | Omitted (standby off) |

When upgrading from GPT-Live-1, let active calls finish on the old API and media workers.
Deploy the 1.1 API and workers together, or route new calls to a separate pool running both updated
components. Check that model discovery lists `openai:gpt-live-1.1` and complete a voice call through
the new pool before retiring the old one.

GAIA's object storage must be enabled for recordings. There is deliberately no provider-storage setting.
Rollback disables new Live admissions while retaining durable records and existing Realtime functionality.
Before opening access to users, verify a call, approval, reconnect and recording playback on the clients you support.
The [hosting guide](../using-gaia/live/live-hosting.md) covers process modes, containers and Helm.
The [operator guide](../using-gaia/live/live-voice-operations.md) covers diagnostics and deployment qualification.

Logical sessions and sockets have different owners: audio stays on the accepting process; durable Run
events deliver worker outcomes. PCM does not enter database, Redis fan-out or job queues. Separate-worker
delivery, pending approval across restarts, active-call drain and recording recovery must be qualified
on the deployed artifacts. An unknown operation outcome requires reconciliation instead of repeating
the action. This does not guarantee exactly-once effects in an external system. Use the
[qualification checklist](../using-gaia/live/live-voice-operations.md#qualification-checklist) and retain
source, configuration and image identities with the results.

## Provider references

| Source | Use |
| --- | --- |
| [GPT-Live-1.1 model](https://developers.openai.com/api/docs/models/gpt-live-1.1) | Supported model and capabilities |
| [Getting started](https://developers.openai.com/api/docs/guides/live) | Voice/backend separation and transports |
| [Migration](https://developers.openai.com/api/docs/guides/live-migration) | Changed continuous audio/context/tool lifecycle |
| [Introducing GPT-Live](https://openai.com/index/introducing-gpt-live/) | Full-duplex architecture context |
| [Managing sessions](https://developers.openai.com/api/docs/guides/live-conversations) | Startup limits, transcript semantics, muting and close; provider storage excluded |
| [Delegation](https://developers.openai.com/api/docs/guides/live-delegation) | Client delegation, context and result delivery |
| [Primary WebSocket](https://developers.openai.com/api/reference/resources/live/primary-websocket) | Primary event/request schema |
| [Sideband WebSocket](https://developers.openai.com/api/reference/resources/live/sideband-websocket) | Session attachment and timestamped sideband output |
| [WebSocket guide](https://developers.openai.com/api/docs/guides/voice-websockets?api=live) | Audio pacing and primary connection |
| [Server controls](https://developers.openai.com/api/docs/guides/voice-server-controls?api=live) | Server ownership and control boundaries |
| [WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc?api=live) | Worker-owned SDP/session creation, data channel and provider media with either app transport |
| [Prompting](https://developers.openai.com/api/docs/guides/live-prompting) | Continuous conversational style and delegation conditions |
| [GPT-Live-1.2 model](https://developers.openai.com/api/docs/models/gpt-live-1.2) | Voice, live video and concurrency limits |
| [Latency and cost](https://developers.openai.com/api/docs/guides/voice-latency-cost?api=live) | Separate voice and reasoning accounting/latency measurements |
| [Voice evaluation Cookbook](https://developers.openai.com/cookbook/examples/audio/voice_agent_evaluation) | Evaluation scenarios and evidence discipline |
| [SDK 7.79.0 release](https://github.com/openai/openai-node/releases/tag/v7.79.0) and [SDK source](https://github.com/openai/openai-node/tree/v7.79.0/src/resources/live) | Live WebRTC video, caller audio delegation and session types |

Windows capture/playback integration also references Microsoft's [audio graph guidance](https://learn.microsoft.com/en-us/windows/apps/develop/media-authoring-processing/audio-graphs)
and [AudioGraphSettings reference](https://learn.microsoft.com/en-us/uwp/api/windows.media.audio.audiographsettings).
Selecting communications processing enables the supported platform path; real headset/speaker acceptance
is still required to assess echo, noise, and Bluetooth behavior.

For deployment checks and known limits, see [operations](../using-gaia/live/live-voice-operations.md).

## Contextual planning

See [Contextual planning and conversation controls](./contextual-planning.md) for Fresh and on-request chats, working-time estimates, read-only comparisons, outcome evidence and voice interruption handling.
