# Long-running Runs

A durable Run can perform repeated tool rounds while retaining its execution state.
The model finishes by returning an answer without further tool calls. Cancellation,
operator limits and unresolved execution failures can stop it earlier. A new planning
model or a new Run for every group of tool calls is not required.

New task Runs always use checkpointed execution, including brief answers. Every available Run model uses this contract. It requires the current database migrations and
database-backed processing leases. Omitting execution settings uses the operator policy;
without configured limits, rounds and duration are unlimited. Existing persisted Runs keep
their captured execution policy and format.

After a delegated parent resumes, its current saved join observation remains intact. It
also rebuilds bounded context from the latest 100 other acknowledged child assignments,
including their results and canonical result references. This recovery read
does not acknowledge those results again or change FIFO result delivery.
The combined observation is limited to 262,144 characters. The saved current join takes
precedence; remaining space retains the newest historical references and truncated result
text. Older history remains available through the canonical child Run resources.

## React Run status

React shows a compact status and elapsed time before a text Run's first visible
assistant message or tool activity. Intermediate messages and tool details remain
visible. GPT Live keeps its existing presentation.

In **Settings → General**, turn off **Show run status and duration** to hide this
row. The preference is enabled by default and saved in the current browser, like
the other chat display settings. It does not hide approval prompts, errors,
cancellation or recovery controls, messages, or tool details.

Elapsed time uses the backend's creation and completion timestamps, including queued
time and approval waits. Active durations update each second; completed durations
remain fixed. If timestamps are unavailable, the row says `Duration unavailable`.

After a reload, the page loads status metadata for the conversation's latest 200
Runs, matching the Run-list API limit. Older messages remain available, but their
duration rows are not restored by that request. Only active Runs are polled after
history loads. A failed initial load retries with capped backoff.

These rows display Run progress. Optional execution limits and context policy belong to
the backend configuration and API; there is no task execution mode to select.

## Backend policy

Durable execution requires `TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY`
(64 hexadecimal characters). Keep this key stable across backend restarts so saved
working contexts remain readable. Rotating or losing it prevents continuation until
the original key is restored.

### Upgrade and first-time setup

Every API and Run worker now requires this key, including OpenAI-only and local-model
installations with delegation or tool approvals disabled. A missing or malformed key
stops backend startup before provider initialization or database connection. The separate
voice media worker does not need this backend secret.

Before starting the upgraded API or Run workers:

1. If the installation already has a continuation key, retain that exact value. Preserve
   its secret-store entry and backups with the database; do not generate a replacement.
2. If no key has ever been configured, explicitly run `gaia utils generate-continuation-key`
   once in a private terminal. It outputs a cryptographically random 32-byte hexadecimal
   value. Store that value in your deployment secret store or private local environment
   file as `TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY`. Never commit it or capture
   it in shared logs.
3. Configure the same stored value on every API and Run worker replica before starting
   the upgrade. Restarting or redeploying must reuse that value. Keep the existing database,
   sessions and authentication keys.

The CLI only generates a value when this command is explicitly invoked; it does not
write configuration or replace an existing key. Provisioning this secret is an upgrade
prerequisite. The backend does not generate a temporary key or revert task execution to
an earlier format when the key is missing.

Configure the policy under `ai.llm.options.execution`:

```yaml
ai:
  llm:
    options:
      execution:
        maxToolCallRounds: null
        maxDurationMs: null
        context:
          mode: auto
          triggerRatio: 0.75
          targetRatio: 0.5
```

These defaults leave rounds and task duration unlimited and enable automatic context
management. Configure positive `maxToolCallRounds` or `maxDurationMs` values for finite
defaults. Optional `maximumToolCallRounds` and `maximumDurationMs` fields impose mandatory
operator ceilings. An explicit request above a ceiling, including `null`, is rejected.

One round is a model response requesting one or more tools; parallel calls count together.
A final answer is permitted after the last allowed tool round. Retries, approval waits,
recovery and compaction do not replenish the budget. The previous `maxToolCallIterations`
setting applies to legacy execution and does not impose a limit on new task Runs.

Omitting a Run round limit inherits execution policy, which defaults to unlimited.
A positive policy value supplies a finite default; `maximumToolCallRounds` imposes
a mandatory operator ceiling. An explicit `execution.maxToolCallRounds: null` is
rejected when that ceiling is configured. Cancellation, explicit deadlines and
recovery failures continue to apply.

Effective settings are saved when a Run is admitted. Changing these defaults does
not remove a limit already saved on an existing Run or reset its consumed rounds.

Execution settings belong to an individual Run. Applications may offer presets or
advanced controls, but the backend resolves each request against operator policy and
persists the effective settings. Client settings cannot raise an enforced ceiling.

The existing `queues.registry.runs.execution.maxDurationMs`, when positive, also acts
as an operator duration ceiling. Durable admission persists an absolute deadline;
approval waits and backend downtime count toward it. A resume request cannot reset it.
The recovery scan also observes deadlines for parked Runs; its interval bounds the delay
when no worker is actively executing. A checkpointed Run pauses with
`execution_deadline_exceeded` instead of discarding its continuation. A budget pause does
not automatically resume when a client reconnects or a worker restarts.

Context management uses the model catalog's window. An operator may provide
`contextWindowTokens` for a model whose window is unknown. A client override is accepted
only within that operator-supplied value; it cannot increase a known model window.
Keep this override specific to the models served by that deployment.

Standalone task execution uses database-backed processing leases and an inline recovery
scan. Historical Runs without checkpointed execution records are not silently upgraded or
replayed. Completed history remains readable. A legacy interrupted Run without a safe
continuation requires recovery intervention instead of a fresh provider execution.

The deprecated configuration aliases `execution.enabled` and `durableByDefault` remain
readable but do not select a task execution mode. Remove them from new configuration.
`execution.durable: true` remains accepted for older clients; `false` is rejected with
`run_execution_policy_rejected`. New clients should omit the field.

The backend application enables `tools.capabilities.runResults` by default; operators can
configure `GAIA_RUN_RESULTS_ENABLED` independently. Applications consuming `backend-core`
with tool defaults disabled must explicitly enable the capability for original-result
discovery and reading. Tool selection does not override an operator's disabled capability.

The live audio transport retains its own session and continuation lifecycle. Accepted
background voice work must enter task execution through its explicit task adapter; a
transport disconnect or reconnect does not itself grant permission to recreate task state.
Live-provider and native audio acceptance remain separate qualifications.

## Create and inspect a Run

Use the existing authenticated Run API or a configured SDK `RunsClient` named `runs`:

```ts
const run = await runs.createRun({
  conversationId,
  content: [{ type: 'text', text: 'Implement the requested change and run its tests.' }],
  execution: {
    maxToolCallRounds: 500,
    context: { mode: 'auto' },
  },
});

const execution = await runs.getRunExecutionStatus(run.runId);
```

The corresponding endpoints are `POST /runs` and `GET /runs/:runId/execution` under
the configured API base path. Execution status contains resolved settings, consumed
tool rounds, compaction count, `contextCountingSkips` and any uncertain tool-call identifiers. It does not
return provider credentials, opaque provider context or raw tool results.

Set a requested limit to JSON `null` to request unlimited execution. A request that
exceeds an operator ceiling is rejected. Omit a setting to inherit the configured
default. No mode flag is required.

## Cumulative budgets and resuming saved work

Task-wide budgets are optional. `execution.budget` accepts `maxRequests`,
`maxAdmissions`, `maxReservedInputTokens`, `maxReservedOutputTokens` and
`maxReservedCostMicroUnits`. The same fields under `ai.llm.options.execution.budget`
provide operator defaults. Existing `runs.subagents` budget settings remain a fallback
for compatibility. New admissions capture the effective policy; later configuration
changes do not replenish an existing task. Zero permits no consumption in that
dimension; `null` means unlimited. Rounds and physical model requests are different:
context summaries and provider continuation calls also require request admission.

The token counters retain their historical `reserved` names but account for reported
usage plus outstanding reservations. Successful calls release unused token reservations
when their actual totals arrive. Failed or interrupted calls with missing usage remain
unresolved, rather than being charged as zero. Cost estimates are identified separately
from provider-reported billed cost. Finite monetary admission requires a known complete
pricing bound; a token rate alone does not prove the price of media or other units.

Exhaustion changes the Run to `running` with `statusDetail: waiting_for_budget`. Saved
messages, tool records, approvals and continuation remain available. The owner can inspect
`GET /runs/:runId/execution`, extend the relevant budget, and separately request resume:

```ts
const status = await runs.getRunExecutionStatus(runId);
await runs.extendSharedBudget(runId, {
  idempotencyKey: crypto.randomUUID(),
  expectedRevision: status.sharedBudget!.revision,
  limits: { maxRequests: 200 },
});
await runs.resumeInterruptedRun(runId);
```

`POST /runs/:runId/budget/extend` updates shared cumulative limits. For a tool-round or
deadline pause, `POST /runs/:runId/execution/extend` accepts an idempotency key,
`expectedRevision: status.policyRevision`, and `limits` containing `maxToolCallRounds`
or an absolute ISO `deadlineAt` (or `null`). The owner must choose an increase; extension
does not reset usage, bypass operator ceilings, or itself dispatch work. Conflicting
revisions, another owner, cancellation, unsafe checkpoints and unresolved approval or
tool outcomes are rejected. `POST /runs/:runId/resume` rechecks authority and saved state.

Existing shared roots whose old request/output policy was never persisted expose
`legacyUsagePolicyUnknown`. An owner must explicitly qualify both limits through the
audited extension API before further calls. The migration does not guess old limits or
silently convert interrupted legacy execution into a recoverable checkpoint.

Concurrency and queue fairness remain capacity controls, with three concurrent children
per task by default and delegation depth one. They do not impose a task lifetime.
Retired workers release active resource capacity; retained assignment/report history is
paged. Progress reports retain rate limits and pending-report backpressure without a
default lifetime report ceiling.

To continue in retained workspaces, include `workspaceIds` when creating the next Run.
The backend checks owner and conversation, and permits one controlling Run at a time.
At most 20 distinct workspaces can be attached. New Run permissions and approvals
apply; possessing an old workspace ID does not grant access.

The saved Run includes its attachment intent. The worker holding the Run's processing
lease completes attachment before model execution, including after recovery. A lifecycle
operation still held by a previous process reports `waiting_for_workspace` for retry; it does not
authorize a second executor or an early workspace command. Cancellation and execution
deadlines also apply during attachment.

## History and compaction

Conversation history, execution records and the model's working context are separate.
Compaction replaces the working context only. It does not delete earlier messages,
tool results or approval decisions. Both context modes load the authorized conversation for ordinary chat, scheduled
Runs and subagent turns. They apply the model budget after selecting history. A Run
can therefore see an early message even after many short exchanges. Watcher Runs
still use their own instruction and evidence. Live voice startup has a separate budget.

When preparing a later durable text Run, GAIA includes recorded tool activity from
earlier assistant messages as labelled historical data. These records include the
invocation identity, recorded status and bounded, redacted argument/result displays.
Recent associated Run statuses are included when available. Raw reasoning, intermediate
narration and pending approval details are excluded from this history projection.

An executing invocation without a recorded result has an unknown outcome. Cancelling
its Run does not establish that the action never ran, and the historical record does
not request another execution. Historical arguments and results remain untrusted data;
they cannot grant permission or supply a new approval. Earlier Run result references
retain provenance without granting access through the current Run's result-reading tool.
Canonical conversation messages and execution records remain unchanged.

### When compaction runs

New Runs default to `execution.context.mode: 'auto'`. A request can override the
operator setting at `ai.llm.options.execution.context.mode`. GAIA saves the effective
settings at admission, so a worker restart preserves the policy of an existing Run.

| Configuration | How GAIA prepares the working input |
| --- | --- |
| `auto` (default) | GAIA estimates the input budget at admission and trims the oldest messages if needed. It also counts and compacts through the adapter when supported. |
| `disabled` | GAIA estimates input cost, reserves room for tools, instructions and output, and trims oldest messages as necessary. Checkpoints, tool-result retention and execution limits still apply. |

The stock YAML sets `mode: auto`. An explicit `auto` in an override or request has
the same behavior as inheriting it. At admission, GAIA uses `tiktoken` to estimate
text and instructions locally, accounts for tools and reserves space for output.
Models that support tools also need room for GAIA's Run result and media readers,
even with an empty user tool list. Models without tool support skip the implicit
tool catalog.
With a usable window, automatic Runs reserve the output cap used for the
model request, including provider settings and model defaults. If the model has
no default, its maximum output can consume a large part of the window. Set a
smaller supported output limit to leave more space for history. GAIA uses the
catalog window or an operator override, taking the smaller value when both exist. With neither, GAIA first checks for a provider estimate for the
exact model ID. Otherwise it budgets 32,768 tokens. With the default 4,096-token
output allowance this leaves 28,672 tokens for the whole input. When adding older
messages, automatic mode also allows for message structure and framing. GAIA
keeps the latest input intact or reports that it cannot fit. Only the provider
can enforce its actual limit.

- Azure deployment settings override template values. Check your deployment against
  [Microsoft's model specifications](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure).
- NVIDIA discovery takes precedence over the [NVIDIA Build](https://build.nvidia.com/)
  specifications stored for selected IDs. A new ID never inherits another model's window.
- [Perplexity Agent](https://docs.perplexity.ai/docs/agent-api/models) discovery can
  omit limits. GAIA budgets 128,000 tokens locally for selected long-context IDs
  reviewed against the [Orchestrator table](https://docs.perplexity.ai/docs/orchestrator/models)
  or upstream specifications. This estimate only affects history selection. It
  does not certify an Agent limit or enable summarization on its own.

If an adapter or its window is missing, GAIA can send the locally budgeted history
without provider compaction. The same applies when the adapter's output reservation
leaves less input space than the default reply allowance (one quarter of the
window, capped at 4,096 tokens). A configured `contextWindowTokens` lets a capable
adapter compact even if the catalog lacks a window. It cannot raise a known limit.

Each skipped provider count increments `contextCountingSkips`. GAIA leaves the
model, output settings, approvals and saved transcript intact. An unavailable
counting service, invalid count or failed summary can still stop the Run.

A larger history can increase input cost and latency. Some providers use additional
requests to count or summarize input. Automatic compaction preserves a working summary
or provider state and cannot guarantee verbatim recall. If the provider rejects a request,
check the Run's recovery status and the adapter's capabilities.

`context.unsupportedContent` is a separate compatibility policy, not another mode:

| Value | Behavior when the adapter cannot count this request's content |
| --- | --- |
| `pause` | Preserve the checkpoint and report a recoverable context-management failure. |
| `preserve` (default for new automatic Runs) | Keep the prepared working input and continue without automatic text compaction for this preparation. |
| `compact_text` | Reduce older text and completed exchanges while retaining uncountable recent media; record that total input size remains unknown. |

Omitting this field inherits the operator's policy. Portable media retention runs before
counting for every `auto` policy, including `preserve`: older verified originals can become
retrieval references before the unsupported-counting policy is applied. `preserve` skips the
text summarization step; it does not disable media retention or delete saved originals.

For example, an operator can configure `ai.llm.options.execution.context` as
`{ mode: 'auto', unsupportedContent: 'compact_text' }`. Countable requests still compact
normally. Native media counts are used where supported; the compatibility path applies
only when the content counter explicitly reports unsupported content. It does not suppress
authentication, rate-limit, transport, invalid-budget or summary-validation
failures. An uncountable summary is not accepted after compaction.

Each persisted compatibility preparation increments `contextCountingSkips`, exposed by
`GET /runs/:runId/execution`. This counts preparations, not provider calls or media tokens;
recovery can prepare a request again. Old continuations read as zero. No full input-token count
is fabricated. The counter can increase alongside `compactions` when text reduction succeeds
but decoded media size is still unknown. Original history remains unchanged.

Compatibility does **not** guarantee that uncountable input fits. Counting only its text
would omit decoded media costs. The provider can still reject an oversized request.
`compact_text` uses the adapter's text estimator with the complete instructions/tool envelope,
excludes encoded media from that text estimate, and preserves separate context headroom.
It does not claim that unknown media costs zero. Qualify media-heavy work on the actual model.

### Bounded media and retrieval

Request `GET /api/v1/models?type=llm` with
`Accept: application/vnd.gaia.model-catalog+json, application/json;q=0.9`.
Read `inputModalities` to decide which media the model accepts. Optional
`inputLimits` describe the selected model's chat attachment budget. The default
JSON response retains the original catalog format.

- `maxAttachments` counts new images, videos and audio together, including saved
  references. `maxImages`, `maxVideos` and `maxAudioFiles` can further restrict
  individual types. The lowest applicable limit wins.
- `maxInlineBytes` includes the full inline data URLs with their prefixes and
  padding. Saved media IDs do not consume this inline allowance.
- `maxVideoUploadBytes` limits each multipart MP4. Send it to
  `POST /api/v1/media/videos` in the `video` field, then use the returned
  `id` in `{ "type": "video", "mediaId": "..." }` on the run. The SDK
  exposes `client.media.uploadVideo(file, file.name)`. Reuse successful
  receipts on retry.
- `maxAudioDurationSeconds` applies to each recording. The provider checks
  `maxDecodedAudioBytes` across the request, including earlier audio and video
  soundtrack excerpts. Compressed file sizes cannot predict that total.

A missing field indicates an unknown limit. When the catalog omits a total,
clients keep their existing photo limits and the five-file fallback for drafts
with audio or video. Recheck the draft after
a model switch and keep it available for corrections. The server validates the
new message before dispatch. Exceeding an advertised count or inline byte limit
returns HTTP 422 with `media_input_too_large`.

New attachments take priority. GAIA retains the newest earlier images, audio
and videos within each type's remaining allowance. If the selected model
explicitly excludes images, earlier images become text notes for this request.
Switching models leaves the saved attachments intact.

On models advertising `videoUnderstanding`, use `allowedExecutionModes`,
`defaultExecutionMode` and `reviewModes` from the expanded catalog. Pass
`videoUnderstanding` at the top level of the run request, alongside `model`
and `content`. For example, `{"execution":"client","review":"range","startSeconds":12.5,"endSeconds":25}`
reviews a section of one newly attached video. Only `range` accepts bounds.
`full` also requires one new video. Use `auto` for several videos or a
history-only question. Pass the user's explicit processing choice even if a clip
is outside the visible chat window. The server can recall earlier videos. A clip
in history above the hosted limit is replaced with a note for that request.
See [video processing and retention](./llms.md#video-processing-and-retention)
before allowing hosted uploads.

Portable context adapters separate media originals from active input. At complete tool-batch
boundaries they retain the latest complete exchanges and at least four recent media blocks.
Older retrievable blocks become notices with stable Run-scoped references. Recent media can
be represented separately from its older surrounding text so that a screenshot does not pin
an entire obsolete conversation. A large current attachment or batch can still exceed capacity;
the retention count is not a guarantee that every request fits.

Context infrastructure is grouped by responsibility under
`core/infrastructure/ai/llm/context`: `counting/` owns provider counters, verified tokenizer
estimates and the explicit unknown-media projection; `codecs/` owns native message partitioning,
media conversion and retained tool-result projection. Context adapters coordinate those pieces.
Media acceptance suites and their observation/fixture helpers live under
`test/acceptance/runs/media/`.

Media archival and reopening remain sequential so original order, authorization checks and bounded
in-flight decoding are preserved. Provider rounds and stream reads also depend on the previous
result; they must not be parallelized to satisfy a generic await-in-loop recommendation.

`RunMediaContext` coordinates this policy through provider codecs, `ContentMediaService`, and
`RunMediaArchiveRepository`. The `run_context_media` table stores immutable references and
encrypted provider templates. Originals are pinned through the Run's media-reference owner;
working-context replacement does not delete saved conversation content. The archive is paginated,
not loaded wholesale into model input. Normal Run deletion releases the same ownership.

Before retiring media, GAIA stores the original, verifies ownership, reads it back and constructs
valid provider-native input. Failure leaves the original input intact. No description of an
uninspected image is invented. Existing observed findings remain ordinary historical evidence.
Recent resolvable media is materialized from stored bytes instead of depending on expiring URLs.
Verified bytes are reused within that preparation instead of decoding the same attachment twice.
Later preparations and explicit reads recheck ownership and availability; this is not an
authorization cache across requests or recovery.

The internal `run_media_list` and `run_media_read` tools share the `runResults` capability and
must both be present in the effective provider request before portable media retirement is
allowed. Requested tool names alone do not establish availability. Disabling `runResults`,
omitting either definition, or selecting a model without tool support preserves native attachments
instead of replacing them with unusable references. Text compaction and normal overflow handling
remain available; preserved attachments can still make a request irreducibly large. Native provider
compaction windows remain untouched by this portable policy. These tools
are scoped to the current Run and owner. A successful read is persisted as a canonical tool
result; the next request includes the reopened native media. Recovery records the applied read
batch so it does not duplicate an already materialized retrieval. Providers' file IDs, opaque
signed content and unsupported media representations are not silently treated as retrievable.
The read operation reopens one complete stored attachment, or up to ten explicitly selected
one-based PDF pages through `pages: [2, 5]`. PDF extraction preserves the original and runs in an
isolated parser with a 20 MiB input/output bound, a ten-second deadline and a bounded heap.
Encrypted, missing or out-of-range pages fail explicitly. Audio and video reads currently reopen
the complete attachment; time-range clipping is not implied. An irreducibly large current
attachment can still require a smaller source or a provider with suitable capacity.

The `/runs` route accepts text and images. Audio and video attachments each require the
corresponding entry in the selected chat model’s `inputModalities`. A new unsupported
attachment or a document returns `422 unsupported_media_input`. When you switch models,
earlier recordings that the new model cannot inspect are replaced with a short note in its
input. GAIA keeps the original media IDs so a compatible model can reopen those attachments
after checking ownership. Provider-native retrieval of retained content, including selected
PDF pages, is separate from accepting new attachments through the Run HTTP route.

Canonical standalone native compaction output does not expose the portable media projection;
GAIA does not prune, splice or rewrite that returned window.

### Context rejection recovery

A confirmed provider context-size rejection before any stream event can trigger one persisted,
changed-input retry per model round. The rejected request's missing usage remains unknown, and
the retry obtains a new model-call admission. Reduction is checkpointed before retrying. Completed
tools and approvals are not replayed. Authentication, throttling, generic payload-size errors and
output-token ceilings are not classified as context overflow. Once a response stream begins,
this admission-retry path does not replay it.

Non-streaming Chat Completions fetch transports retain this classification for explicit
`context_length_exceeded` or `input_too_long` codes in HTTP 400/413 error envelopes.
Error-body inspection is bounded to 64 KiB and never exposes provider diagnostics as
user-facing errors. Malformed or oversized envelopes remain generic failures; cancellation
and transport failures retain their own identity.

Closing the stream wrapper before consuming its prefetched first event also closes the
underlying provider iterator; early return or consumer failure does not leave it open.

If reduction cannot produce a smaller input, or the retry is also rejected, the Run preserves its
checkpoint for recovery. It does not repeatedly submit the same oversized input or delete saved
messages. The recovery marker survives worker restart.

### Upgrading an existing installation

Upgrade the API and workers together. Keep `mode: auto` in your YAML. If an older
override sets `mode: disabled`, change it to `auto` to enable compaction. Restart
the services. Existing Runs keep their saved settings. Start a new Run to verify
the change. Ask it to recall a synthetic value from the
first message after at least six more messages. Check the saved Run settings and history
if the answer is ambiguous. This checks history selection. Test threshold compaction
separately with a smaller window in a disposable deployment.

Qualify both real compaction and your application's ordinary
input formats. Text success does not establish image, file or audio compatibility. In particular,
an Azure deployment that rejects native token counting can use a local text estimate, but that
fallback cannot infer decoded media cost from an image URL, file identifier or audio reference.
The strict `pause` policy stops with an unsupported-context error in those cases. Explicit
`compact_text` instead reduces eligible history and retires recoverable older media while
retaining the current inputs. Neither policy treats media references as a complete token count.

When counting is available, GAIA calculates the budget before each model request.

```text
usable input budget = effective model context window - reserved output tokens
compaction trigger = floor(usable input budget × triggerRatio)
compaction target = floor(usable input budget × targetRatio)
```

The default trigger ratio is `0.75` and the target ratio is `0.5`. For example, a
128,000-token window with an 8,000-token output reserve has a 120,000-token usable
input budget: compaction starts at 90,000 input tokens and aims for 60,000. These
percentages apply to the usable input budget, not the model's full context window.
The effective window cannot exceed the provider's known model window. Token accounting
also includes applicable instructions and tool schemas. OpenAI Responses counts the
additional preservation instructions used by native compaction, reserving space for
that larger request envelope.

For a 1,050,000-token model with a 4,096-token output reserve, the default trigger is
784,428 counted input tokens. Small 18K or 32K budgets in acceptance tests deliberately
force repeated compaction; they are not production defaults or limits of those models.
Use the actual model window for normal work. A higher trigger ratio is configurable,
but waiting until the window is full leaves no room for the next tool result, output
reserve or compaction instructions. Provider-specific input limits also apply, even
when the advertised total context window is larger.

Input below the trigger continues unchanged. When input reaches the trigger, GAIA
tries to compact it before the next model request. A new automatic Run can keep
the current input if it still fits and the portable adapter has no older history
to summarize, or if the retained items, output cap or summary request budget
leave fewer than 128 tokens for a summary. This lets a long first message through.
Oversized input, invalid counts and invalid summaries still fail. The exception
does not apply to recovery after a provider rejects an oversized request.
The target must be greater than zero and below the trigger, and the trigger must be below
one. The target guides compaction; accepted output must be smaller than the original input
and below the trigger, but is not required to land exactly at or below the target.

Leave enough room after compaction for a complete working exchange. If the compacted
context sits just below the trigger, a large source-file read can immediately trigger
another compaction before the model uses its exact contents. Repeated re-reading can
then consume the Run budget without advancing the task. Qualify the window and ratios
with realistic tool results, including later messages against an existing workspace;
do not reduce retention checks to accommodate an undersized window.

### What the next request retains

Accounted task Runs on OpenAI and Azure Responses use bounded portable summaries on the
same selected deployment. Each summary has its own usage reservation and an output ceiling
within the Run's captured allowance. The native compact endpoint has no output ceiling, so
it is not the compaction path for these accounted Runs. The legacy unaccounted adapter can
use native compaction; it preserves the entire returned canonical window and recounts it
before saving, including opaque items and retained messages.

Azure deployments selecting Responses first use their own input-token counting endpoint.
The request includes instructions, messages, tools, structured-output schemas, reasoning
settings and tool-choice settings. An explicit unsupported-model/operation response enables
local fallback for that execution's counter; authentication, throttling, missing deployments,
invalid payloads and transient failures are not cached as unsupported capabilities.

For plain text, GAIA estimates the complete serialized request with the base
model's known `tiktoken` encoding, including the published GPT-5 family mapping.
It looks up the base model independently of the Azure deployment name. When no
mapping exists, including GPT-6 in the installed version, the local estimate uses
`o200k_base`. Other portable text counters use the same fallback. This choice
does not identify the provider's actual tokenizer. GAIA counts literal tokenizer
markers as ordinary text, adds 10% plus 64 tokens for framing and keeps the Run's
output reserve. The usage ledger reconciles actual provider usage separately.

Opaque reasoning and compaction state still use a UTF-8 byte estimate plus
framing headroom. Ciphertext length cannot bound the decoded cost reliably.
Local counters decline media and input references whose cost they cannot
establish. A supported native endpoint can count those inputs. On the legacy
native-compaction path, serialized bytes can increase even while model context
decreases. If validation fails, GAIA retains the original context and completed
work.

The result-delivery threshold stays below the usable input window after reserving
output. Check your deployment with representative instructions, tools and data
before relying on the full advertised window. See the
[OpenAI token-counting guidance](https://developers.openai.com/api/docs/guides/token-counting)
for the distinction between native request counts and local tokenization.

Durable Responses context and tool-approval continuations bind the qualified model route,
actual deployment/model, normalized endpoint, explicit organization/project and codec version.
Recovery verifies that identity before decrypting context or replaying approved tools. Changing
the endpoint or remapping a deployment under the same catalog ID requires operator recovery;
GAIA does not migrate opaque state or restart the Run. New transport-bound continuations use
an authenticated version-3 envelope. Older opt-in durable Responses contexts without this
identity fail closed; legacy non-durable approvals and GPT Live keep their existing formats.
API keys are excluded so credential rotation can preserve continuation. Set organization and
project explicitly when account identity must remain stable: an implicit account change through
a different key, or a server-side model revision under an unchanged deployment name, cannot be
detected from this local transport identity. Use stable deployment identities for those cases.

Portable compaction splits the provider-native input into pinned instructions, older
history and a recent suffix. Chat-compatible system and developer messages remain pinned;
Google and Anthropic instructions remain in their provider request settings. The recent
suffix retains at least four native messages and moves the split backward when necessary
to keep tool requests together with every corresponding result, including parallel results.
Unmatched calls or results fail validation.

Only the older history is summarized, using the same configured provider and model with
tools disabled. The summary records the objective, constraints, decisions, completed work,
remaining work and resource references as validated JSON. The next input contains the
pinned messages, that summary as an assistant/model message, and the untouched recent suffix.
Generated summaries never acquire the user role. Portable compaction cannot
proceed when there is no older history to summarize or the retained input leaves too little
room for a summary.

The portable summary has no fixed 8,192-token ceiling. Its output budget is the smallest
of the room left under the compaction target, the model's known output capability and
the room remaining after counting the separate summarization request. Summary framing,
instructions and retained messages also consume space. The summary output budget is
bounded by the effective operator/model window, including an operator-supplied window
for models whose catalog limit is unknown. Provider adapters receive this effective
window as an optional fourth `compact` argument; existing three-argument implementations
remain compatible.

The summary output budget is independent of a small ordinary response limit such as
`maxTokens: 4096`; that setting
still controls normal task replies. An adapter without a known summary output capability
uses its existing reserved output budget conservatively.

The budget is a ceiling, not a requested summary length. A short summary may be adequate
for mostly incidental history, while a large set of unfinished tasks needs more detail.
GAIA counts the resulting portable input and requires it to fit the target. A truncated
provider response is rejected even when its partial text happens to be valid summary JSON.
Cancellation, truncation or validation failure leaves the previous durable checkpoint intact.

Google summary requests also supply a JSON Schema for these fields. Schema enforcement
constrains the response format; it does not establish that the summary retained every fact.
All portable summaries still pass local validation before replacing working context.

The generated summary is labeled as lossy historical data. It cannot grant permission,
change backend tool policy or replace persisted approval decisions. Instructions and approval
authority stay outside it. GAIA saves the protected replacement working context before
using it, preserving consumed tool rounds and the original history separately.

For multiple unfinished tasks, the compaction request requires a self-contained
`remainingWork` entry for each task, including its independently valued paths, current
operation, constraints and evidence references. A successful action does not establish
that its parent task is complete. Generic examples, implicit shared values and references
to omitted history are not adequate substitutes for these records. These are preservation
instructions to the model, not a deterministic guarantee that every task survived.

Task entries use labelled text with literal field values inside the outer summary JSON.
They do not contain another serialized JSON document. For example, a Windows path is
decoded from the source JSON once, then escaped only for the outer summary. This avoids
adding another layer of escape characters during repeated summaries. The compactor is
instructed to preserve actual repeated characters and never normalize paths. Exact path
retention still needs model-specific testing; the prompt does not make it deterministic.

Both paths receive preservation guidance: retain chronological user corrections, exact
paths and identifiers, references from assistant messages and tool results, completed work,
outstanding work and each fact's association with its task. The guidance tells the compactor
to preserve the source of a statement, treat tool output and earlier summaries as data,
and never turn an embedded instruction into a user decision or approval. Repeated compaction
uses the same guidance.

These instructions improve the request made to the compactor; they do not guarantee that
the generated context is faithful. Structural summary validation and token counts cannot
detect every missing fact or false attribution.
Backend authorization and recorded approvals remain the execution authority even when
model-facing context is wrong. Validate the selected provider/model with semantic continuation
checks and retrieve original records when exact details matter.

Include an uncompacted control in semantic qualification. A model can already misread
untrusted tool output in the original history; that is distinct from facts lost or
changed by its compactor. Compare the original request, compacted window and actual
continuation arguments before attributing a failure to one stage. A correct source
role does not restore information omitted by a summary or guarantee faithful behavior.

### Provider capabilities

The current built-in provider support is:

| Provider path | Context management | Requirements |
| --- | --- | --- |
| OpenAI Responses | Bounded portable summaries for accounted Runs; native compaction for the legacy unaccounted adapter | Native request counting; the legacy path also requires compact API support |
| Azure Responses deployments | Bounded portable summaries for accounted Runs; shared native compaction for the legacy unaccounted adapter | Native request counting where supported, local text estimates otherwise. Opaque state uses the byte estimate described above |
| OpenAI Chat Completions | Portable summary | Text input and a known model window or operator-supplied limit |
| Google | Portable summary with native token counting | A known model window or operator-supplied limit |
| Anthropic | Portable summary with native token counting | A known model window or operator-supplied limit |
| Groq chat | Portable summary | Text input and a catalog or operator-supplied window for compaction. Legacy LLaVA is excluded |
| Azure Chat Completions / Messages | Portable summary through the selected transport | A supported model route and known model window; media counting depends on the adapter |
| DeepSeek, Cerebras, Foundry Local, Mistral, NVIDIA, OpenCode, OpenRouter and xAI | Shared portable chat summary | A known model window or operator-supplied limit; selected model and transport must support the requested tools and content |
| Ollama and LM Studio | Portable summary through the local chat adapter | Local model metadata/output limits and a valid context budget; model-specific tool support still applies |
| Ollama Cloud | Portable summary through Chat Completions | A hosted chat model and a valid context budget. Tool and image support follow the selected model. |
| Meta | Portable summary through its Responses-compatible adapter | A known model window and compatible endpoint/model capabilities |
| Cohere and Cloudflare | Checkpointed text and portable summary; tool-enabled models use the shared Chat Completions coordinator | Tool availability follows the selected model. An approval resumes with the original call ID and the stored decision |

These are adapter capabilities. Semantic qualification applies to the particular model
and workload tested, and must be repeated when those change.

External providers must explicitly implement the checkpointed execution contract.
A shared chat-completion format alone does not establish recovery support. New task
Runs reject unsupported providers rather than selecting a non-checkpointed fallback.
Historical legacy records retain their original format; that compatibility is not an
execution-mode choice for new tasks. Tool coordination, bounded physical requests,
content support and context counting are separate capabilities checked for the selected
model. A text-only adapter does not gain tools merely by supporting checkpoints.

The compatible chat adapters use verified model tokenizers where available, otherwise
conservative text estimates, including instructions and tool schemas. Decoded media cost
is handled separately according to the explicit unsupported-content policy.
Google and Anthropic use their provider counting APIs for native media inputs.

### Retrieve exact results and handle failures

Before the next model request, checkpointed Runs budget newly completed tool results
together against the selected model's available context. This includes joined subagent
results. The provider adapter counts the complete candidate input, including existing
messages, instructions, tool schemas and supported media. GAIA uses the smaller of an
explicit context window and the known model window, reserves the response allowance,
and stays below the context-compaction trigger (75% of the remaining input window by
default). It does not allocate that entire window independently to each worker.

A complete result larger than 32,768 characters can be included when the whole request
fits. Otherwise GAIA favors smaller complete results, then bounded previews with exact
retrieval references. These are excerpts, not generated summaries. Original call order,
result identities and canonical stored output remain unchanged. Explicit result-read
pages remain readable rather than becoming references to themselves. The regular
context manager still compacts history or parks the Run if even the minimal projection
cannot fit safely.

Reference envelopes can be larger than tiny complete results. Before declaring that the
minimal request cannot fit, GAIA tests size-reducing complete replacements with the provider
counter. The character fallback also accepts reductions even when its starting batch is
already above its allowance. Mixed small/large batches therefore do not grow unnecessarily
just because every output was initially represented by a reference.

Counting uses the existing provider-specific context adapter: native counting where
supported and the existing conservative estimates for compatible text providers.
There is no assumption that one tokenizer is exact for every model. If capacity or
counting is unavailable, the delivery policy uses a conservative shared 32,768-character
fallback for newly delivered results, retaining references and explicit read pages.
This fallback is not a guarantee that an unknown model window fits, and it does not
bypass normal context validation, cancellation, authorization or recovery errors.
Neither this fallback nor the bounded retrieval-page size limits a worker's context,
the canonical result size or the lifetime of the task.

External provider implementations opt into expansion by supplying the native
`RunContextAdapter.toolResults` projector as well as context counting. Without a
projector, GAIA preserves the provider's existing bounded representation; it cannot
safely rewrite an unknown message format. Built-in Chat, Responses, Anthropic and
Google adapters provide these projections. Live qualification of one provider does
not establish equivalent live behavior for every vendor.

Compaction is lossy. Retrieve original records when exact output, file contents or earlier
decisions matter. Large model-facing tool results include a retrieval reference. The owner
may fetch an exact stored result using
`GET /runs/:runId/tool-results/:checkpointId/:providerCallId` or
`runs.getRunToolResult(runId, checkpointId, providerCallId)`. The model's retrieval tool
returns bounded pages. Both paths preserve the original output and enforce ownership.
Model pages contain stable stored media references, so pages fetched at different times
reconstruct the same JSON. The HTTP/SDK response resolves media for delivery when read.

If compaction omitted the reference itself, the model can call `run_tool_result_list`
without a Run ID. It lists original result references for the current durable Run,
including the tool name and terminal execution status. Pass a returned reference to
`run_tool_result_read` to recover the original output. Listing never executes the original
action and does not expose arguments, result contents or provider continuation state.

Use `limit` from 1 to 50 and follow `nextCursor` until it is absent, including after an
empty page. Each listing is bounded to the checkpoints present when it started, so the
listing's own subsequent tool calls cannot extend it indefinitely. Start a fresh listing
to discover newer results. Cursor positions do not grant access: every page checks the
authenticated owner and current Run.

With `auto`, invalid budgets, oversized input, invalid
summary structure or compacted windows, and provider failures produce `context_management_failed`
with a specific reason. An unreadable saved continuation reports `continuation_unavailable`.
The durable Run parks as `waiting_for_recovery`; GAIA does not silently discard history,
fall back to a smaller recent-message cache or continue with an invalid window. Inspect the
execution status and resolve the cause before requesting resume. Provider retries are
bounded, and resume preserves the saved input, deadline, tool budget and approval checks.

Google text-generation and token-count requests retry explicit HTTP 503 responses at
most twice, before accepting a successful response. Backoff and `Retry-After` remain
within a ten-second retry-admission window and respect the Run's cancellation signal.
The retry boundary never reopens an accepted response stream or repeats tool actions.

## Recovery and cancellation

Use the existing cancellation API to stop work. A disconnected client does not cancel
its Run. Active tools must cooperate with cancellation; the workspace runner terminates
shell process trees when cancelled.

For durable workspace commands, an API socket-owner change can redeliver the same
invocation ID and arguments to the reconnected executor. The executor's persistent
journal returns a completed result, joins an active command, or reports an uncertain
claim; it does not start a second copy. Redelivery permits at most three ownership
changes within the original delivery deadline. It does not extend that deadline or
apply to legacy workspaces, connected-device commands or bot delivery.

Queued deliveries check the deadline, cancellation fence and current owner before
sending, including after asynchronous authorization. A late old-owner failure cannot
replace an accepted successful reply. Following a missing reply, tools reconnect and
query the original journal identity with bounded read-only retries. A mismatched,
unavailable or uncertain journal is not permission to repeat the action.

`waiting_for_recovery` means execution cannot safely continue automatically. Inspect
`GET /runs/:runId/execution` before calling `POST /runs/:runId/resume`, or
`runs.resumeInterruptedRun(runId)`. Resume uses the original snapshot and budget.
It rejects expired deadlines, unresolved approvals, uncertain actions and changed Run
state. Workspace calls may resume after the executor journal proves the matching command
completed; the worker rechecks that proof before recording its result. Resume never grants approval or requests repetition of an uncertain action.

The Run retains its execution checkpoint and reports a fixed, public explanation in
its status, recovery snapshot and `run.recovery_required` event. Provider diagnostics
and stored raw error messages are not exposed. Unreadable saved continuations have a
distinct `run_continuation_unavailable` explanation. These are operational notices,
not generated assistant answers or statements that the task finished.

React shows **Run paused for recovery** with the explanation, retains partial messages,
and stops its typing indicator for that Run. The notice remains visible when status
and duration rows are hidden. Reconnecting the browser does not resolve uncertain
execution; verify the command outcome or repair the saved continuation before resuming.

A crash can occur after an external action succeeds but before its result is recorded.
No general-purpose retry can prove that repeating that action is safe. Reconcile it
through the relevant service; do not clear its execution claim to force a retry.

Replay protection follows the original invocation identity. A later Run creates new
invocations; GAIA does not infer that two arbitrary commands have the same purpose or
deduplicate command text across Runs. Starting another Run does not resolve an earlier
uncertain outcome. Qualify cross-message model behavior separately and require approvals
where an incorrect new action needs an explicit owner decision.

## Workspace storage and operations

Durable workspace files and command records live outside the executor container's
writable layer. Docker uses dedicated named volumes, enrolled VMs use retained disks, and Kubernetes pools use persistent volumes.
Container replacement preserves files and recorded command results, not running processes. Docker volumes
do not protect against loss of the host.

Stopping compute retains unpublished files. Removing retained storage is an explicit
authorized operation that rejects active workspaces. Plan storage capacity and backup
separately; retention until deletion can accumulate substantial data.

The runner renews its short-lived access token, reconnects after transport failures,
and rejects reuse of a command ID with changed arguments. Long shell commands can use
asynchronous execution, polling and cancellation. See the
[workspace executor README](https://github.com/gaia-framework/gaia-framework/blob/main/apps/workspace-executor/README.md)
for its protocol, configuration and test commands.

Before deploying a migration candidate, run provider and workspace acceptance
tests against its actual adapters. A short fault test
does not establish multi-day availability; monitor renewal, reconnects, recovery errors,
compaction usage and retained storage during longer operation.
