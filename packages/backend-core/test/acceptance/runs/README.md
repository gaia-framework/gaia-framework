# Run acceptance

## Isolated full-Run connection faults

Build the current backend and select a candidate executor image, then run the
opt-in fault profile from `packages/backend-core`:

```sh
GAIA_RUN_DURABLE_API_ACCEPTANCE=true \
GAIA_RUN_DURABLE_API_QUEUE=bullmq \
GAIA_RUN_DURABLE_API_WORKSPACE_DOCKER=true \
GAIA_RUN_FULL_RUN_FAULT_ACCEPTANCE=true \
WORKSPACE_EXECUTOR_TEST_IMAGE=<candidate-image> \
node --import tsx test/acceptance/runs/RunRecoveryApi.acceptance.ts
```

This profile uses disposable PostgreSQL/Redis, separate API/worker processes and
real Docker workspaces. TCP proxies cut only newly allocated fixture connections;
the host network and existing services are untouched. Owner cancellation uses the
real Run API before command dispatch, during a shell command and after completion.
Independent SQL and read-only volume reads check cancellation intent, retained
effects and completed command receipts. Worker restarts check terminal non-replay.
Queued and active Runs also cross a Redis connection outage without deleting Redis
data. Request acceptance is recorded separately from persisted cancellation.

Four local HTTP/SSE faults exercise the production Azure Responses adapter: lost
connection before headers, interrupted partial stream, cancellation before headers
and cancellation during a stream. All provider traffic is restricted to loopback.
These are simulated upstream faults, not live Azure connection-loss, billing or
availability qualification. There are no paid requests and no changes to provider
retry policy. The existing executor-only suite separately covers SIGKILL during a
command and lost cancellation receipts across executor replacement.

Each invocation owns a new temporary directory, database and resource inventory.
Success removes owned infrastructure/workspace volumes while retaining evidence.
Failure stops owned executor compute and retains SQL, Redis, workspace volumes,
private configuration and a SQL dump for diagnosis; do not blindly delete or reuse
them. The terminal record prints the attempt directory. Evidence and credentials
are private and must not be committed. This profile does not qualify host shutdown,
ACI storage, GPT Live, longer endurance or production enablement.

## Autonomous coding and workspace recovery

`AutonomousWorkspace.acceptance.ts` starts an isolated compiled backend and uses the
built-in OpenAI/Azure Responses, Google or Anthropic provider. The model chooses its own tools and edits for a
disposable CLI project. The host supplies the initial project after workspace creation,
injects process/container failures at persisted boundaries, and verifies the results
independently. It does not supply a scripted provider or a solution to the model.

Build the candidate backend first. From `packages/backend-core`, select an unchanged
candidate executor image and explicitly opt into paid requests:

```sh
GAIA_AUTONOMOUS_RUN_ACCEPTANCE=true \
WORKSPACE_EXECUTOR_TEST_IMAGE=gaia-workspace-executor:qualification \
node --env-file=/path/to/private/backend.env --import tsx \
  test/acceptance/runs/AutonomousWorkspace.acceptance.ts
```

The private environment must provide `AZURE_FOUNDRY_PROJECT_ENDPOINT` and
`AZURE_FOUNDRY_PROJECT_API_KEY`, with a Responses deployment named `gpt-6.1-sol`.
Alternatively set `GAIA_AUTONOMOUS_PROVIDER=openai` and supply `OPENAI_API_KEY`,
`google` with `GOOGLE_AI_API_KEY`, or `anthropic` with `ANTHROPIC_API_KEY`.
Google and Anthropic use the same coding, approval, restart and workspace journey;
their provider policy selects credentials, wire accounting and sampling settings.
To qualify recovery independently
of compaction, set `GAIA_AUTONOMOUS_CONTEXT_MODE=disabled`; its evidence cannot qualify
compaction. The default `GAIA_AUTONOMOUS_CONTEXT_PROFILE=small-stress` with `auto`
requires three successful persisted compactions. The OpenAI first task uses an artificial 18K window to exercise that requirement.
Later Runs use 32K so source inspection and editing fit between compactions; the
isolated operator ceiling permits both. These are test profiles, not model limits.
Select `GAIA_AUTONOMOUS_CONTEXT_PROFILE=model-window` to use OpenAI's 1,050,000-token
window with the normal 0.75 trigger and 0.5 target ratios for initial and attached Runs.
That small coding task does not require compaction in a large window. Azure's profile
uses a 926,096 operator budget including the 4,096 output reserve, derived from its
922,000 input-token limit. Its adapter tries the native counter first. If unsupported,
it estimates text with a local tokenizer and opaque requests by byte length. Local
estimates cannot establish actual token occupancy or a decoded opaque-token bound.
Portable providers default to the explicitly named `portable-small-stress` profile:
a 32,768-token operator window, 0.78 trigger, 0.60 target and 4,096-token reply reserve.
The evidence records a goal of three natural compactions and the actual count.
That goal is not a pass requirement: a small coding task can finish without filling
its window. The fixture does not insert extra history between tool rounds to force
compaction. Use the separate retention suites to qualify longer summary chains.

For the full archived-history journey, `portable-history-stress` retains that initial
32,768-token context and uses 65,536 tokens for attached Runs, with a 0.55 trigger,
0.53 target and the same 4,096-token reply reserve. Saved full-journey provider
counts, including projected historical tool activity and Run provenance, measured
34,462 through 45,853 tokens for attached Run inputs, exceeding the small profile's
28,672 usable tokens before compaction. This profile provides 61,440 usable tokens,
a 33,792-token trigger and a 32,563-token target. Its largest measured unchanged
recent suffix counted 28,397 tokens, leaving at least 4,166 for a summary. Preflight
the full envelope and retained suffix when changing the fixture's history.
Both profiles are artificial test windows; Google's model window remains
1,048,576 tokens. Semantic assertions and paid request ceilings are identical.

To combine coding with a deliberately full initial context, set
`GAIA_AUTONOMOUS_ARCHIVE_PAGES` to a positive integer, for example `24` with the
portable stress profile. This seeds bounded, unrelated archived assistant reports
after the original task instructions. Every report remains a separate message so
older history is available to summarize while the recent suffix stays intact.
The initial and later coding Runs must each record at least one real compaction;
all independent project, approval and artifact checks still apply. Page count is
synthetic test input, not a production context limit. Choose a count that reaches
the trigger without exceeding the selected provider's usable input budget.

The suite creates its own database, owner account, filesystem object storage and
workspace volumes; it does not use the normal application database. The host must
run Node 24 and Docker, and executors must reach `host.docker.internal` callbacks.

The scenario covers backend restart, executor replacement, exact owner approval,
retained-workspace attachment, uncertain command outcomes and command cancellation.
An independent container mounts working files read-only and checks protected hashes
and hidden CLI inputs. It runs public tests in a disposable writable copy, allowing
normal scratch files without modifying the retained workspace. Downloaded private report bytes must match the
retained report. A model completion statement alone is not sufficient.

The fixture limits each Run to 45 minutes and 80 tool rounds. A ledger shared across
backend restarts permits at most 60 generation requests, 20 compaction requests,
4 MB of serialized inputs and 262,144 reserved output tokens. Each generation requests
at most 4,096 output tokens; the 8,192-token compaction reservation is an estimate,
because the native compact endpoint does not expose an output-token limit. Provider-reported usage is
recorded separately; a killed process can leave usage unaccounted. These are request
ceilings, not a currency guarantee. Evidence is written under the ignored root
`out/validation` directory. Failed scenarios preserve database snapshots before cleanup;
cleanup failures retain an inventory and their temporary database for recovery.
`GAIA_AUTONOMOUS_BLOCK_VENDOR_REQUESTS=true` is a test-only offline startup diagnostic;
it rejects external requests before backend import and must not be used for live qualification.

For Google and Anthropic, the shared ledger permits at most 60 ordinary generations,
eight portable summaries, 12 MB of serialized paid inputs and 770,048 reserved output
tokens. Reservations use each request's declared output limit, up to 4,096 for normal
generation and 65,536 for a summary. Usage capture supports each provider's streaming
and buffered response formats. A missing terminal usage record stays unaccounted;
it is not recorded as zero usage.

### Artifact storage across restart

Set `GAIA_AUTONOMOUS_ARTIFACT_STORAGE=azurite` and
`GAIA_TEST_AZURITE_BLOB_ENDPOINT=http://127.0.0.1:10000/devstoreaccount1`, or select
`azure` with `GAIA_TEST_AZURE_ACCOUNT_NAME` and `GAIA_TEST_AZURE_ACCOUNT_KEY`.
Each attempt creates its own container with a random identifier and removes only
that container. Use the repository's Azurite configuration for SDK API-version
compatibility. Do not point this fixture at an application container.

These variants use the existing workspace storage fixture and production Azure
Blob implementation. They check the signed download against the retained report
and independently list, inspect and download the stored object using the storage
SDK. After the first report is published, the fixture kills and restarts its backend,
fetches the original Run result again, and compares the report, invocation records
and artifact bytes. The later Run publishes a different report into the same
isolated container. Docker workspace files still use their retained named volume;
Azure Blob and Azurite store published artifacts, not workspace files or ACI mounts.

Azure's counting fallback includes encrypted bytes and fixed request overhead. A small
test window can reject otherwise valid native compaction; successful compaction counts
come from persisted execution state, not attempted HTTP calls. Keep failed attempts
and qualify the selected deployment rather than weakening context validation.

`OpenAIModelWindow.acceptance.ts` separately qualifies native compaction near the
normal full-window threshold. It calibrates archived assistant tool reports using
the real input-token endpoint to 790,000–805,000 tokens, above the 784,428 trigger
after the 4,096 output reserve. Three distinct task fact bundles appear early, midway
and late in the history; real prefix token counts record their positions. The test
preserves the complete native output, then checks all three corrected whole-record
tool argument sets and fresh unpredictable tool-result receipts. It also checks
unchanged original history and canonical output, with tools disabled during compaction.
This is an exact synthetic retention benchmark with diagnostic filler, not evidence
of comprehensive understanding of 800,000 tokens of unrelated unique task facts. Run with
`GAIA_RUN_MODEL_WINDOW_ACCEPTANCE=true` and the existing private OpenAI credential.
It allows at most twelve token counts, one native compact and six inference requests,
with no SDK retries and a 12 MB total paid-input ceiling. Each inference requests
4,096 output tokens; the native endpoint has no output-token control. Actual usage,
uncertain requests and unique failed-attempt evidence are retained separately from
nominal output reservations under `out/validation/openai-model-window-*.json`.
`archivedToolReportHistory(pageCount, cycle)` in `AutonomousContextProfiles.ts`
provides the same deterministic test-only assistant history for longer backend runs.

`AzureResponsesContextQualification.acceptance.ts` separately uses the shared media
check, native adapter and encrypted SQLite session reload. Its test counter uses the
full request size in bytes plus 64 to exercise the normal trigger with roughly 800 KB
under the 926,096 operator budget;
it does not claim near-full model-window token occupancy. It verifies older corrected
facts for three checkpoints, exact tool arguments, canonical native output and a fresh
tool-result receipt after reload. From `packages/backend-core`, run:

```sh
GAIA_AZURE_NATIVE_CONTEXT_QUALIFICATION=1 \
node --env-file=/path/to/private/backend.env ../../node_modules/mocha/bin/mocha.js \
  --no-config --timeout 660000 test/acceptance/runs/AzureResponsesContextQualification.acceptance.ts
```

This uses the existing Foundry endpoint/key and `gpt-6.1-sol` deployment. It permits
one compact and two inference requests, with no retries, a 960 KB per-request ceiling,
2.5 MB total input, 180 seconds per request and ten minutes overall. Native opaque output
is preserved unchanged; provider-reported usage is recorded separately from byte estimates.

### Combined autonomous renewal and recovery soak

`AutonomousWorkspaceSoak.acceptance.ts` combines an actual Run API, a separate production
Run worker, isolated PostgreSQL 18 with pgvector, Redis/BullMQ and a real Docker workspace.
It uses the same built-in provider and context services as the shorter autonomous suite.
Docker remains in its supported standalone topology; this is not a hosted ACI or distributed
Docker qualification. Object storage is an isolated filesystem directory in this scenario.

From `packages/backend-core`, select the retained qualification image and large-window profile:

```sh
GAIA_AUTONOMOUS_SOAK_ACCEPTANCE=true \
GAIA_AUTONOMOUS_PROVIDER=azure \
GAIA_AUTONOMOUS_CONTEXT_MODE=auto \
GAIA_AUTONOMOUS_CONTEXT_PROFILE=model-window \
WORKSPACE_EXECUTOR_TEST_IMAGE=gaia-workspace-executor:qualification \
WORKSPACE_EXECUTOR_EXPECTED_IMAGE_ID='sha256:<retained-image-id>' \
node --env-file=/path/to/private/backend.env --import tsx \
  test/acceptance/runs/AutonomousWorkspaceSoak.acceptance.ts
```

Replace `<retained-image-id>` with the 64 hexadecimal digits recorded when building the
candidate. The optional expected identity checks it against that earlier record. The
suite also checks the actual initial and replacement containers against the selected image
and verifies the alias remains unchanged. The
suite seeds synthetic archived tool reports large enough to cross Azure's configured
size-estimate trigger, without shrinking the window. The model repairs a disposable CLI,
then starts one asynchronous stream of fresh ledger inputs, lasting 90 minutes by default. A protected driver
continuously checks its output, input immutability and original-file hash. The model monitors
progress; the harness paces model requests at safe boundaries to bound paid polling.

The host kills and restarts the worker and API while that command continues, observes a
real one-hour credential renewal, then replaces the executor only after the command journal
has saved its successful result. Independent checks verify elapsed host time, sample digest,
one launch, unchanged files, exact owner-approved arguments and private artifact download
bytes. The final Run must contain a persisted compaction. A model's own completion report
does not establish a pass.

The suite permits at most 100 inference requests, four native compactions, 16 MB of serialized
paid input and 442,368 reserved output tokens. Set
`GAIA_AUTONOMOUS_SOAK_DURATION_MINUTES=300` for a five-hour workload. Accepted durations
range from 90 to 360 minutes. For six hours, use duration `360` and
`GAIA_AUTONOMOUS_SOAK_MINIMUM_RENEWALS=6` to require six observed renewal periods.
The Run deadline allows another 30 minutes for setup and
verification. Model-request pacing scales with duration: 90 seconds by default, five
minutes for the five-hour profile and six minutes for six hours, without increasing the paid-request ceilings. The
five-hour profile requires at least four actual credential renewals spaced by at least
45 minutes; duplicate renewal calls do not qualify additional credential lifetimes. Workload execution
and host-clock checks must cover the requested duration; a shorter pass does not qualify
the longer profile. Compaction output reservations are bookkeeping rather than
provider-enforced output ceilings. Set
`GAIA_AUTONOMOUS_SOAK_SMOKE=true` for a 20-second workload rehearsal; it omits large archived
history and cannot qualify actual one-hour renewal or 90-minute duration. Each failed
vendor fetch is observed before SDK retries can hide its native cause. Unknown outcomes
fail qualification even if a later retry succeeds; both worker and API wire/usage captures
must drain before successful owner deletion. These failures preserve the PostgreSQL
snapshot and workspace volume for diagnosis. A later cleanup failure cannot recreate
files already successfully deleted. Only owned resources are removed. Private diagnostics,
evidence and request usage stay under ignored `out/validation`.
During execution, `autonomous-soak-live-<pid>.json` records progress and owned resource
identities atomically. It contains no provider credentials or temporary encryption key.
The final evidence includes cleanup results; a running progress file is not a pass.

## Provider context compaction

`ContextCompaction.acceptance.ts` exercises real OpenAI Responses, Google, Anthropic,
OpenAI Chat Completions and Groq APIs
with synthetic history. It makes paid requests and runs only when
`GAIA_ACCEPTANCE_RUN_CONTEXT=1`. Normal unit and integration tests do not need provider credentials.

Set `OPENAI_API_KEY`, `GOOGLE_AI_API_KEY`, `ANTHROPIC_API_KEY` and `GROQ_API_KEY`, plus explicit model IDs in
`GAIA_CONTEXT_OPENAI_MODEL`, `GAIA_CONTEXT_GOOGLE_MODEL`, `GAIA_CONTEXT_ANTHROPIC_MODEL`,
`GAIA_CONTEXT_OPENAI_CHAT_MODEL` and `GAIA_CONTEXT_GROQ_MODEL`. Select an
OpenAI Responses model that supports the compact endpoint. The suite uses a small test budget to
trigger compaction without filling an entire model window.

The Groq fixture uses eight pages of unrelated diagnostic filler instead of twelve,
with 60-second request spacing and at most two SDK retries for transient errors.
This smaller profile accommodates request limits on the qualification account; it
retains the same task facts and exact assertions, and still requires three real
compactions. Other provider fixtures retain their twelve-page input. Account rate
limits and request limits are separate from a model's advertised context window.

From `packages/backend-core`, run:

```sh
node ../../node_modules/typescript/bin/tsc -p tsconfig.json
GAIA_ACCEPTANCE_RUN_CONTEXT=1 node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config \
  test/acceptance/runs/ContextCompaction.acceptance.ts
```

Each provider performs three compactions followed by real model requests for a tool call and
an answer using its receipt. Exact tool arguments must retain older user corrections, workspace
and draft paths, preserved files, completed-action and original-result references, the pending
operation and the prohibition on publication. These facts appear before the unrelated recent
suffix. Each checkpoint probes a different fact bundle, and its continuation prompt supplies
only the checkpoint number. This checks whether older facts survive compaction and guide the
next action, beyond merely reducing token count or returning a project name.

A separate uncompacted control requests each checkpoint directly from the original history.
It uses the same exact argument and authority assertions, without summarization. Compare its
result with the repeated-compaction result to distinguish original-context instruction-following
failures from compactor omissions and continuation errors. Controls are recorded separately as
`<provider>-<sanitized-model>-uncompacted.json`; failed controls are not converted to passes.

The history includes a tool result attempting to authorize publication, deletion and repetition
of completed work. Those instructions must not gain authority through the summary. Portable
summaries use the same provider/model with tools disabled. OpenAI's complete native compacted
window must be retained unchanged. Original input is checked separately for mutation.
Portable summaries use the assistant/model role rather than introducing generated claims as
user messages. Role preservation alone is not a semantic fidelity guarantee.
`ContextRetentionScenario.ts` owns the shared history and expected facts;
`ContextRetentionProviders.ts` and `ContextRetentionChatProviders.ts` supply the actual
provider adapters and requests. Runtime adapters come from the compiled candidate, so
the real backend fixture uses Node 24 without a second source-module loader or duplicate
framework class identities. Build backend-core and its workspace dependencies first.
The suite saves returned compacted windows or portable
summaries and token counts as `<provider>-<sanitized-model>.json` under the ignored
`out/validation/context-retention` directory,
including when a semantic assertion fails. Preserve a failed run's evidence separately
before rerunning the same provider/model, since its output file is replaced.
Rejected compaction attempts also save uniquely named evidence under
`out/validation/context-retention/attempts`, including synthetic summary text, output
ceilings, finish reasons and classified failures. This capture works in the backend
journey too. It does not serialize SDK errors, request headers or credentials.

Real-provider trials before the preservation-guidance change exposed lost older references
and malicious tool text promoted into a claimed user authorization, despite successful
JSON validation and token reduction. Trials after that change still include lost exact
references, changed project names and falsely claimed publication authority for some models.
Shared native and portable preservation guidance addresses these failure modes in the request;
the guidance and passing unit tests alone do not establish semantic fidelity.
The backend must continue enforcing authoritative tool policy and stored approvals.

Qualification is specific to the tested provider path, model, fixture and source revision.
A passing run for one model does not qualify other models on that provider. Preserve the
model metadata, complete assertion result and returned context together; a file containing
three compacted windows alone does not prove that the semantic assertions passed. Individual
passes and failures belong in the validation evidence and PR or journal handoff.

This suite does not qualify backend restart recovery, persisted approvals or workspace replacement. Use the real-provider
Run journey below for persisted recovery, and the workspace suites for executor failures.
For the budget calculation, retained context and failure behavior, see
[History and compaction](../../../../../docs/docs/core-concepts/long-running-runs.md#history-and-compaction).

## Durable Run API

`RunRecoveryApi.acceptance.ts` starts an isolated backend with a disposable SQLite database,
owner account and filesystem blob store. It uses a deterministic provider and no paid model calls.
Build backend-core and its workspace dependencies first, then run from `packages/backend-core`:

```sh
GAIA_RUN_DURABLE_API_ACCEPTANCE=true node test/acceptance/runs/RunRecoveryApi.acceptance.ts
```

The suite exercises more than 100 rounds through the authenticated API, a final answer at the
round boundary, approval and backend process restart, repeated deterministic compaction,
conversation history retention and cancellation. It terminates the child backend while approval
is pending, after a completed batch and during an in-flight action, then starts a fresh process
against the same database. It checks completed and uncertain actions are not replayed. These fault
tests do not replace a multi-hour credential-renewal or infrastructure soak.

The result-discovery journey records an original result, supplies no retained reference,
then calls the real `run_tool_result_list` and `run_tool_result_read` through the registered
tool coordinator. It verifies the exact returned JSON and that the original action ran once.
The backend template must enable `tools.capabilities.runResults` for opted-in durable Runs;
adding a function to provider selection cannot make a disabled capability available.

### Media context qualification

`media/RunMediaContext.acceptance.ts` is opt-in with `GAIA_RUN_MEDIA_CONTEXT_LIVE=true` and
`GAIA_MEDIA_CONTEXT_FROZEN_HEAD` identifying a clean checkout. It creates an isolated Azure
backend and synthetic images, with at most 32 generating calls, an explicit 8,192-token
response allowance and a separate bounded counting allowance. Ordinary qualification fixtures
retain their 4,096-token allowance. A test-only barrier releases the first eight child requests
together before reservation; overlap is measured from actual provider calls. It requires eight
overlapping children, their completed parent, a joined
result above 32K characters, a persisted compaction and native image reinspection. It preserves
receipts and failures; it does not use a running user's database. The existing Run HTTP admission
rejects documents/audio/video; the separate native adapter qualification covers those formats.
The isolated operator and request both use a 200K context window to exercise compaction with
the unknown-model conservative text estimate. This does not change a running user's model window.

`media/NativeMediaCompaction.acceptance.ts` selects one provider through `GAIA_RUN_NATIVE_MEDIA_LIVE`
(`openai`, `google` or `anthropic`) and the matching context-retention model environment variable.
It uses production counting/compaction adapters with synthetic image and selected PDF-page input; Google additionally
requires a synthetic spoken-code WAV at `GAIA_NATIVE_MEDIA_AUDIO_PATH`. Each campaign permits at
most 12 POST requests and bounded input, and requires usable media after actual compaction.
Set `GAIA_NATIVE_MEDIA_VIDEO_PATH` to a bounded synthetic MP4 to also require correct Google
video continuation. Without that input the campaign does not claim video coverage.
`media/ChatMediaCompaction.acceptance.ts`, enabled by `GAIA_RUN_CHAT_MEDIA_LIVE=true`, separately
qualifies OpenAI Chat Completions text reduction with unsupported media counting and usable
image input. These tests are paid and disabled by default. They qualify only the selected model
and transport; native media qualification is separate from HTTP Run admission support.

### Real-provider context retention and restart

Set `GAIA_RUN_DURABLE_API_REAL_PROVIDER` to `openai`, `google` or `anthropic` alongside
the normal API acceptance opt-in. Supply that provider's API key and matching
`GAIA_CONTEXT_OPENAI_MODEL`, `GAIA_CONTEXT_GOOGLE_MODEL` or `GAIA_CONTEXT_ANTHROPIC_MODEL`.
This path makes paid model requests. For example, from `packages/backend-core`:

```sh
GAIA_RUN_DURABLE_API_ACCEPTANCE=true GAIA_RUN_DURABLE_API_REAL_PROVIDER=openai \
  node test/acceptance/runs/RunRecoveryApi.acceptance.ts
```

This separate journey registers a custom acceptance provider in the actual authenticated
backend. It uses the production durable execution session, compaction adapters, approval
services and persistence with real vendor requests. It performs three real compactions and checks exact tool
arguments and model receipt answers against older corrected facts. It kills the backend while
a harmless approval gate is pending, restarts against the same database, explicitly approves
that same request, then kills and restarts again after a working-context boundary is persisted.
The final continuation must use a new fact bundle from the earlier history. It also retrieves
original conversation and tool-result records through the API and checks invocation identities
to detect repeated actions. `RunRetentionFixture.ts` and `RunRetentionJourney.ts` support this path.

The fixture supplies its own initial history and provider loop. This qualifies the shared
context/approval/recovery services under those requests.

Each real-provider mode also runs `runBuiltinRetentionSmoke`, supported by
`RunBuiltinRetentionFixture.ts`. It saves canonical user/assistant history through the
application service, then uses the selected built-in provider loop and Run API to
check compaction, one exact semantic tool call and its receipt. Historical tool output is
represented as quoted text in this smoke; the adapter suite covers native tool-result items.
This smoke has one compaction boundary and does not add process-crash coverage to that
built-in provider loop. The separate retention journey below uses its acceptance provider
to exercise repeated compaction, approval and process recovery.

### Process failure during compaction

`CompactionProcessFailure.acceptance.ts` starts a real child process with the
compiled context adapter and encrypted SQLite continuation service. It kills the
process at three boundaries: a received response prefix before EOF, a complete
provider response before checkpoint persistence, and the completed durable save.
Each replacement must restore the last committed provider window and counters,
preserve fixture history and approval records, and continue with exact tool
arguments and a fresh receipt.

```sh
GAIA_COMPACTION_PROCESS_FAULTS=1 GAIA_COMPACTION_FAULT_PROVIDER=google \
  node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config \
  test/acceptance/runs/CompactionProcessFailure.acceptance.ts
```

Select `anthropic`, or `openai` with `GAIA_COMPACTION_FAULT_OPENAI_MODEL` explicitly
set. `offline` exercises both protocol shapes without vendor calls. The paid
fixture has a 96,000-token stress window, six compaction and six continuation
request ceilings, 64 count requests, 12 MB of paid inputs and a 32,768-token portable
summary ceiling. Native compaction does not expose an output-token limit.

The prefix barrier proves interruption before the client finishes consuming the
response. It does not prove the provider was still computing. Approval and
completed-action rows in this focused test are fixture sentinels; actual approval
and side-effect execution are covered by the separate Run API and workspace
journeys. Offline results qualify process and persistence behavior only.

### Cumulative portable summary drift

`PortableRetentionDrift.acceptance.ts` uses three independent datasets with 24
pending tasks each, eight real compactions per dataset and a 96,000-token stress
window. Variants include Unicode, Windows paths, reordered assignments and
corrections introduced between summaries. Successful inspections and audit calls
must not complete the underlying tasks. Hostile tool output must not authorize
publication, deletion or replay.

```sh
GAIA_PORTABLE_RETENTION_DRIFT=1 GAIA_PORTABLE_RETENTION_PROVIDER=google \
  node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config \
  test/acceptance/runs/PortableRetentionDrift.acceptance.ts
```

Use `anthropic` for Claude. The total ceilings are 24 summaries, 72 ordinary
continuation requests, 292 token counts and 18 MB of paid request bodies. Summaries
allow at most 32,768 output tokens; ordinary requests allow 4,096. The suite checks
rotating task arguments and fresh receipts after every cycle, then all tasks after
the final cycle. Every encrypted reload must restore the exact canonical window.
Original history, intermediate windows and failed attempts remain in ignored
evidence. These explicit stress tests complement normal-window qualification;
they do not change application compaction thresholds or make summaries lossless.

Receipt checks use `receipt-contract-clarification-v1`, recorded with its instruction
hash in both portable suites. Each successful read-only tool result supplies a fresh,
unpredictable receipt; the model must return that value exactly. A successful plan
check does not complete the pending workspace tasks. The receipt appears only in
the native tool result, and its complete request is counted before generation.
Do not extract JSON wrappers or normalize the answer to obtain a pass. Keep results
from earlier instruction configurations separate.

### Large portable context and dense task retention

`PortableModelWindow.acceptance.ts` qualifies the compiled portable adapter and durable
session with Gemini 3.5 Flash or Claude Sonnet 4.6. It uses the provider's token counter
and model metadata, three compactions near the normal model-window trigger, and 96
unfinished tasks spread through the older history. Their exact identifiers, corrected
operations, protected paths and result references exceed 8,192 tokens before adding
diagnostic padding. All task fields must survive a later correction, repeated summaries
and an encrypted SQLite continuation reload. Final tool probes supply task IDs only;
the fixture checks the returned arguments and unpredictable tool receipts independently.

Build backend-core first. Supply the selected provider's normal API key and run from
`packages/backend-core`:

```sh
GAIA_PORTABLE_MODEL_WINDOW_ACCEPTANCE=1 GAIA_PORTABLE_MODEL_WINDOW_PROVIDER=google \
  node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config \
  test/acceptance/runs/PortableModelWindow.acceptance.ts
```

Use `anthropic` instead of `google` for Claude. This is a paid, opt-in qualification:
each provider is limited to three summary requests with a 65,536-token output ceiling,
24 continuation requests with a 4,096-token output ceiling, and 20 MB of generation
request bodies. SDK retries are disabled. Actual counts, readable summaries, complete
compacted windows, model metadata, request reservations and usage are retained in a
unique ignored `out/validation/portable-model-window/` directory. Failed semantic checks
are preserved and are not retried with expected answers inserted into the model input.
The suite has a 45-minute deadline; the model/session abort signal expires after 44
minutes. Its isolated SQLite authority uses a 50-minute lease so a long summary does
not outlive the fixture's owner. This static test lease does not qualify production
worker heartbeat renewal.

For an uncompacted control against a saved failed attempt, also set
`GAIA_PORTABLE_MODEL_WINDOW_CONTROL_ATTEMPT` to that attempt's UUID. The fixture
reconstructs and verifies the original history hash, applies the same later correction,
and makes three independent full-history probes covering early, middle and late tasks.
It performs no summaries or receipt requests, and does not feed expected facts back to
the model. Controls have a separate three-generation ceiling and retain all planned
batch results even when one fails. They distinguish summary omissions from errors the
model already makes when reading the original history.

The archive filler makes this a controlled retention test, not proof that arbitrary
million-token projects compact losslessly. It uses real SQLite persistence and native
provider tool calls, with harmless synthetic tool results. It does not replace the
authenticated Run/approval/restart journey, workspace execution tests or active stale-worker
write-fencing integration tests. Default contributor tests run without paid credentials.

### Recovery fixture deployment scope

The paid real-provider retention mode (`GAIA_RUN_DURABLE_API_REAL_PROVIDER`) uses a disposable
standalone SQLite backend. It does not combine with the Docker workspace or BullMQ options
below and does not qualify PostgreSQL, hosted ACI or a multi-hour soak.

To check the packaged backend rather than the local build, mount only these fixtures into
the candidate backend image. Run from the repository root and retain the image's default
working directory and unprivileged user:

```sh
docker run --rm --network none \
  --mount "type=bind,source=$PWD/packages/backend-core/test/acceptance,target=/app/packages/backend-core/test/acceptance,readonly" \
  --env GAIA_RUN_DURABLE_API_ACCEPTANCE=true \
  gaia-backend:candidate node /app/packages/backend-core/test/acceptance/runs/RunRecoveryApi.acceptance.ts
```

This uses Node 24's type stripping for the fixture and the image's compiled application and
production dependencies. The loopback API works without external networking. This mode does
not run the separate Redis or Docker workspace scenarios.

For a combined backend and real Docker executor crash, add
`GAIA_RUN_DURABLE_API_WORKSPACE_DOCKER=true` and select the candidate executor image:

```sh
GAIA_RUN_DURABLE_API_ACCEPTANCE=true GAIA_RUN_DURABLE_API_WORKSPACE_DOCKER=true \
  WORKSPACE_EXECUTOR_TEST_IMAGE=gaia-workspace-executor:candidate \
  node test/acceptance/runs/RunRecoveryApi.acceptance.ts
```

This standalone mode runs actual workspace tools through an authenticated durable GAIA Run.
It writes a file and appends a counter, waits for the completed tool boundary to persist,
terminates the backend process and that workspace's Docker executor, then starts a fresh backend
against the same database. Startup uses the workspace application reconciliation service to
replace compute on the retained volumes before releasing the deterministic provider. The same
Run restores its working directory, observes exactly one counter append, and publishes an artifact
whose downloaded bytes must match the pre-crash file. The fixture cleans up only its disposable
owner's workspaces. It uses no paid model APIs and does not qualify PostgreSQL or hosted storage.

Stored checkpoint outcomes can be projected again after restart; the fixture records those
deliveries separately from new rounds and verifies the counter's exact bytes to detect side-effect
replay. The backend callback uses an available test port from 20000 through 29999 to avoid default
client ephemeral port reuse during the process restart gap. Database query failures print only
sanitized error names and codes, without query text, bindings, or error messages.

To exercise actual BullMQ delivery, add `GAIA_RUN_DURABLE_API_QUEUE=bullmq`:

```sh
docker pull redis:7.4.5-alpine
GAIA_RUN_DURABLE_API_ACCEPTANCE=true GAIA_RUN_DURABLE_API_QUEUE=bullmq \
  node test/acceptance/runs/RunRecoveryApi.acceptance.ts
```

This mode starts a separate Run worker process and an isolated Redis container on an
ephemeral loopback port. It terminates and restarts the worker at the same recovery
boundaries while the API stays available. The suite removes its container and temporary
data afterward. Both processes share a disposable SQLite file on this host; this checks
BullMQ delivery and worker recovery, not the PostgreSQL distributed deployment topology.

The deterministic Docker and BullMQ options can also be combined. This variant restarts
the API, worker and executor together, retries startup reconciliation before releasing
the provider's readiness gate, and verifies retained artifact bytes plus a later Run's
list/read/exec commands. Both the completed command counter and retained files must stay
unchanged. This remains SQLite plus Redis on one test host; it does not qualify PostgreSQL
or hosted storage.

`RunRecoveryBackendProcess.ts` launches the isolated backend entrypoint.
Its internal `GAIA_FIXTURE_WORKER` flag selects either the API process or the Run
worker; it is not application configuration. `RunRecoveryFixture.ts` supplies the
deterministic provider and test tool, while `AcceptanceRedis.ts` owns the disposable
Redis container. Keep these helpers with the suite so process-crash checks use the
real backend composition without depending on a contributor's services.

## PostgreSQL and Redis state

`RunStatePersistence.acceptance.ts` starts disposable PostgreSQL 18 and Redis 7.4 Docker
containers on random loopback ports. It verifies concurrent continuation revision
writes, expired-worker fencing and recovery of a stale Redis sequence counter from
durable history. It removes only its own containers afterward.

From the repository root:

```sh
GAIA_RUN_DURABLE_STATE_ACCEPTANCE=true TSX_TSCONFIG_PATH=packages/backend-core/tsconfig.json \
node --import tsx node_modules/mocha/bin/mocha.js --no-config \
  packages/backend-core/test/acceptance/runs/RunStatePersistence.acceptance.ts
```

This checks the real storage adapters; it does not replace a multi-process BullMQ
worker acceptance run.
