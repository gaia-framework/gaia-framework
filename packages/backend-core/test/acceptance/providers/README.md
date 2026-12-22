# Provider release contracts

TypeScript suites cover supported capabilities without a separate command
for each model or investigation. They are excluded from normal unit/integration
discovery and never read the application's private environment file.

From the repository root, `yarn test:provider-acceptance` loads the suites but
skips all external cases unless an explicit flag is set:

| Suite | Opt-in | Inputs |
| --- | --- | --- |
| `ImageProviders.acceptance.ts` | `GAIA_RUN_IMAGE_PROVIDER_ACCEPTANCE=true` | Selected provider credentials; optional evidence directory |
| `TextProviders.acceptance.ts` | `GAIA_RUN_TEXT_PROVIDER_ACCEPTANCE=true` | Provider credentials and explicit text model identifiers |
| `ClaudeProviders.acceptance.ts` | `GAIA_RUN_CLAUDE_PROVIDER_ACCEPTANCE=true` | Selected direct/Foundry credentials, explicit models and an absolute private evidence directory; `GAIA_CLAUDE_ACCEPTANCE_REQUEST_LIMIT` (default 32, maximum 200) sets the request ceiling of a new ledger |
| `SpeechProviders.acceptance.ts` | `GAIA_RUN_SPEECH_PROVIDER_ACCEPTANCE=true` | `GOOGLE_AI_API_KEY` and absolute private `GAIA_SPEECH_PROVIDER_OUTPUT_DIRECTORY` |
| `VideoProviders.acceptance.ts` | `GAIA_RUN_VIDEO_PROVIDER_ACCEPTANCE=true` | Google key and an absolute private evidence directory |
| `VideoProviders.acceptance.ts` | `GAIA_RUN_MUSE_VIDEO_ACCEPTANCE=true` | Meta key and an absolute private evidence directory |
| `SubagentProviders.acceptance.ts` | `GAIA_RUN_SUBAGENT_ACCEPTANCE=true` | Azure project credentials and the `azure/gpt-6.1-sol` deployment |
| `SubagentParallel.acceptance.ts` | `GAIA_RUN_SUBAGENT_PARALLEL_ACCEPTANCE=true` | Azure project credentials and the `azure/gpt-6.1-sol` deployment |
| `SubagentProviderMatrix.acceptance.ts` | `GAIA_RUN_SUBAGENT_MULTI_PROVIDER_ACCEPTANCE=true` | Explicit Google and Anthropic keys; optional existing Docker workspace image |
| `SubagentProtocols.acceptance.ts` | `GAIA_RUN_SUBAGENT_PROTOCOL_ACCEPTANCE=true` | One explicit `GAIA_SUBAGENT_PROTOCOL_PROFILE`: `azure-chat`, `azure-messages`, `groq-chat` or `openai-chat`, and its selected credential |
| `SubagentLongWorker.acceptance.ts` | `GAIA_RUN_SUBAGENT_LONG_ACCEPTANCE=true` | Private metadata from the explicit Azure long-worker readiness fixture |
| `SubagentProgress.acceptance.ts` | `GAIA_RUN_SUBAGENT_PROGRESS_ACCEPTANCE=true` | Explicit Azure, Google or Anthropic credentials and provider/protocol selection |

Read the suite's environment checks before enabling it. Image tests exercise
production generation and byte-editing adapters, decode media and check format
and content. Text tests exercise completed and streamed SDK responses and usage.
Persisted request/image budgets bound paid work; retries do not bypass budgets.
Missing credentials fail before a request is reserved or sent.

`GoogleModels.acceptance.ts` provides opt-in compatibility checks for explicit Google catalog
models. Set `GAIA_RUN_GOOGLE_MODEL_ACCEPTANCE=true`, `GOOGLE_AI_API_KEY`, an absolute private
`GAIA_GOOGLE_MODEL_OUTPUT_DIRECTORY`, and a comma-separated `GAIA_GOOGLE_ACCEPTANCE_MODELS` list.
Run it from backend-core:

```sh
node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config test/acceptance/providers/GoogleModels.acceptance.ts --exit
```

Supply credentials
through the child environment; do not load normal database/account state.

Text models exercise completed and streamed output with usage. Gemini 4 additionally exercises
JSON/reasoning levels and signed function continuation; Hydrogen includes `xhigh`. Native image
models generate an image, save and decode its bytes, then edit that saved reference with no function
tools. These provider checks do not certify authenticated browser flows or full chat persistence.
Every physical synthesis request reserves against one persisted 64-request/12-image ledger before
dispatch, including SDK continuation. Explicit `GAIA_GOOGLE_MODEL_REQUEST_LIMIT` and
`GAIA_GOOGLE_MODEL_IMAGE_LIMIT` values may select ceilings up to 128 requests/24 images;
changing an existing ceiling must retain every reservation and record the reason separately.
There are no automatic retries or model substitutions.
Do not reset a ledger for reruns; use `--grep` to select only outstanding cases.

GPT Image 2.6 cases include static generation/editing and provider-native GIF
generation/editing. Select only those paid cases with `--grep "gpt-image-2\\.6"`;
that matrix records eight requests. A fresh default-suite ledger allows 18 images so
the 10 generation cases and 8 edits can complete; existing ledgers keep their
original ceiling. GIF cases require OpenAI preview access and verify that at least one
later decoded frame differs from the first. A change that starts after the
second frame still passes. Identical frames fail. An access denial is retained as a failed
qualification, not retried with a static format or another model.

To test FLUX 3.1, set `GAIA_RUN_IMAGE_PROVIDER_ACCEPTANCE=true`,
`GAIA_IMAGE_ACCEPTANCE_PROVIDER=bfl` and `BLACKFORESTLABS_API_KEY` in the
test process, then run `yarn test:provider-acceptance --grep "Image provider generation and byte editing"`.
This selection reserves one generation and one edit of a synthetic reference.
It downloads and decodes both PNGs and checks the requested color change. Use
`GAIA_IMAGE_PROVIDER_OUTPUT_DIRECTORY` for the absolute path to the campaign's
private files and persistent budget ledger. The default matrix still selects
OpenAI, Meta and Google. Set the provider to `openai`, `meta` or `google` to run
only that provider's cases.

Set `GAIA_IMAGE_ACCEPTANCE_PROVIDER=meta` to include Muse Image 2 generation
and editing in WebP. Add `--grep "muse-image-2[.]0"` to run just those two
requests. The default multi-provider matrix retains its original budget.

## Retained workers and progress

`SubagentProgress.acceptance.ts` runs two parent tasks in the same conversation,
restarts the disposable backend between them, and reuses one worker. It checks
worker reports, an explicit intermediate parent update, child lineage, remembered
context and the original parent's terminal state. It uses the production Run and
provider paths with its own authentication keys and database. Build backend-core
first and provide credentials explicitly to the test process.

The same suite also checks three independently assigned subagents reporting to
one parent. It verifies each report's originating execution, distinct task names
in the parent's own intermediate updates, and all three verified final results.
Use `--grep "attributes progress from three"` to select only this case. Canonical
Run overlap and simultaneous delivery are separate deterministic integration
checks; model timing alone does not prove simultaneous provider requests.

Select `GAIA_SUBAGENT_PROGRESS_PROVIDER=azure|google|anthropic`. Azure defaults to
`GAIA_SUBAGENT_PROGRESS_PROTOCOL=responses` with `azure/gpt-6.1-sol` and high
reasoning; `chat_completions` selects `azure/gpt-4.1`, and `messages` selects
`azure/claude-sonnet-5`. Google and Anthropic require protocol `native` and use
`google/gemini-3.8-flash` and `anthropic/claude-sonnet-4-6` respectively. Required
credentials are the Azure project endpoint/key, `GOOGLE_AI_API_KEY`, or
`ANTHROPIC_API_KEY`. The fixture enables only the selected provider; it never
falls back to direct OpenAI.

`GAIA_SUBAGENT_PROGRESS_SPECIALIST=anthropic` adds the explicit cross-provider
profile to an Azure parent campaign. It requires `ANTHROPIC_API_KEY`, creates an
owned Sonnet 4.6 Assistant with no extra tool permissions, and checks the same
worker/model is reused after restart. Without this option, no saved Assistant is
created. The specialist instructions do not contain the remembered marker or
product.

For example, with Azure credentials already in the process environment:

```bash
GAIA_RUN_SUBAGENT_PROGRESS_ACCEPTANCE=true \
GAIA_SUBAGENT_PROGRESS_PROVIDER=azure \
GAIA_SUBAGENT_PROGRESS_PROTOCOL=responses \
yarn test:provider-acceptance --grep "Live retained worker progress"
```

Each parent task has a 32-request reservation ceiling, a 67,108,864-token aggregate
input reservation ceiling, a 4,096-token output cap per request and a four-minute
observation deadline. Input reservations use the selected model's conservative
context ceiling, rather than an estimate of actual billed input. Repeating the suite incurs
new vendor usage; these task-local bounds are not a cumulative spending ledger.
The deterministic progress integration suite separately holds a child open until
the test observes the parent's update, proving that progress does not require
child completion. These provider checks do not qualify every client, physical
audio, or production deployment.

The subagent suite starts its own candidate backend, authentication keys and disposable SQLite storage. It exercises real `/runs` delegation with Azure high reasoning, retained worker context, a saved specialist and process restart. Build backend-core first. Set `AZURE_FOUNDRY_PROJECT_ENDPOINT` and `AZURE_FOUNDRY_PROJECT_API_KEY` in the test process, then run `yarn test:provider-acceptance --grep "Live Subagent"`. It never reads a development environment file and does not qualify other vendors or native UI by itself. Calls are bounded by the candidate's shared request/output limits; this suite does not enable direct OpenAI.

The ten-worker case uses the same explicit Azure credentials and high reasoning.
Enable its flag and run `yarn test:provider-acceptance --grep "Ten-worker Azure"`
after building the backend. Its disposable root permits ten concurrent workers,
ten total workers, 32 model requests and four minutes of execution. It checks
varied assignment lengths, at least five simultaneously running canonical child
Runs, mixed completion states, and exact structured results for every worker and
the parent. It does not claim that ten real provider calls overlapped. The
deterministic `SubagentParallel.integration.test.ts` separately holds ten actual
synthetic provider calls open together in standalone and distributed modes and
checks staggered settlement and released capacity. Neither suite changes
production limits or qualifies a different vendor or client UI.

The long-worker case separates candidate readiness from paid inference so clients
can observe progress. Build the backend, provide only explicit Azure project
credentials and `GAIA_SUBAGENT_WORKSPACE_IMAGE`, then run the maintained
`test/integration/subagents/support/ui/StartSubagentUiFixture.ts --long-worker-ready`
with Node 24 and `--import tsx`. It prepares a zero-Run conversation and private
metadata, allows frontend origin `http://127.0.0.1:5392`, and expires after four
hours. Set `GAIA_SUBAGENT_LONG_METADATA` to that metadata path before enabling
the acceptance case. One Azure high-reasoning worker performs two assignments
in separate workspaces using `python3`; both published JSON files are downloaded
and independently verified. Each root is capped at 32 model requests and twelve
minutes. Repeating against used metadata requires a separately authorized
`GAIA_SUBAGENT_LONG_RETRY=true`; it creates a new conversation and retains the
previous attempt's IDs. These are root-local bounds, not cumulative billing.

For signed-in browser previews, use one cookie-authenticated fixture per hostname
in a browser profile. Cookies ignore port numbers: a background tab using another
isolated backend on `127.0.0.1` can reject its neighbor's refresh token and clear
their shared cookies. Close obsolete preview tabs or use separate browser profiles
before signing in; retain the backend processes and evidence. Verify a fresh
session through normal access-token expiry before diagnosing a runtime refresh
failure.

The separate matrix suite selects `google,anthropic,cross,workspace` through
`GAIA_SUBAGENT_PROVIDER_CASES`. It requires `GOOGLE_AI_API_KEY` and `ANTHROPIC_API_KEY`
in the test process and enables only those vendors. Direct OpenAI stays disabled.
Defaults are `google/gemini-3.8-flash` and `anthropic/claude-sonnet-4-6`; override with
`GAIA_SUBAGENT_GOOGLE_MODEL` and `GAIA_SUBAGENT_ANTHROPIC_MODEL`. Sonnet's adaptive
thinking fits the 4096 output reservation; manual-thinking models requiring more than
that cap are deliberately rejected rather than expanding a delegated request.
Each root has a 24-request and 98,304 reserved-output-token ceiling, plus a four-minute
Run deadline. Repeated campaigns incur fresh provider usage and must remain explicitly
authorized; these root-local bounds are not a cumulative money ledger.

The workspace case additionally requires `GAIA_SUBAGENT_WORKSPACE_IMAGE` naming an
already available candidate Docker image. It delegates writing a synthetic marker to
an ephemeral workspace, publishes it as owner-scoped Media, downloads the original
bytes, and requires the child result to reference the artifact. Fixture shutdown
finishes only workspace IDs created by that disposable backend, including failure paths.
An unavailable executor or provider is a failed/pending qualification, not artifact or
cross-provider acceptance. No credentials, signed URLs, tool arguments or file bytes
are written to the test report.

The selected-protocol suite uses actual parent/child Runs, a durable wait, two turns on the same
worker, retained context and canonical tool identities, with provider streaming requested both
off and on. Azure Chat and Messages select their buffered/streaming transports accordingly;
OpenAI Chat's existing lifecycle-event implementation streams on the wire even with the
request flag off. Its passing off/on cases qualify those GAIA flows, not pure buffered wire IO.
`GAIA_SUBAGENT_PROTOCOL_MODES=buffered|streaming|both` scopes an explicit campaign. Profiles
select verified deployments/models: Azure GPT-4.1 Chat Completions, Azure Sonnet 5 Messages,
Groq GPT-OSS 120B Chat Completions, and direct OpenAI GPT-4.1 mini Chat Completions. Azure
GPT-4.1 uses the existing deployment-map configuration with its known whole-context ceiling.
Direct Mini is an explicit test-owned model definition installed only in the disposable worker;
it does not change the normal catalogue or reroute GPT-6.1 through an unsupported protocol.

Build backend-core first and use Node 24. Direct Mini additionally requires
`GAIA_SUBAGENT_OPENAI_CHAT_BUDGET_USD=3` and an existing persistent
`GAIA_SUBAGENT_OPENAI_CHAT_LEDGER` initialized with `emptyOpenAIAcceptanceLedger()`.
Retain the same ledger across retries; the suite never clears it. A physical fetch guard
permits at most 24 Mini Chat requests, 4096 output tokens each, text bodies of at most 40KB,
and reserves 50K input tokens per request. At the October 21 verified $0.40/$1.60 per-million
Mini input/output rates, its maximum conservative reservation is $0.6372864. The existing
GPT-6.1 Responses campaign retains its separate default guard and $3 ceiling. Model access,
deployment availability, quota and protocol failures remain distinct outcomes. These tests
do not qualify every approval/cancellation/restart path, client UI, or production deployment.

Google text cases use the production Google service and the installed GenerateContent SDK with
automatic request retries disabled. Set `GAIA_GOOGLE_ACCEPTANCE_MODEL` to a native or qualified
catalog model, including `gemini-4-carbon`. The short completed/streamed contract uses low reasoning
and a capped output request; it does not qualify tools, approvals, native image editing or browser UI.
Those boundaries have deterministic tests and separate documented live evidence. Keep new
acceptance ledgers separate from historical campaigns and never reset an exhausted budget.

Speech tests synthesize one short transcript with each supported Google TTS model
through the production adapter and isolated worker. They validate the original
WAV file and retain its bytes in the private output directory. The shared budget
allows two total synthesis attempts, including failures and uncertain outcomes.
Keep that ledger between reruns; do not reset it to bypass the limit. These tests
do not establish native playback/export or subjective audio quality.

Add a new case when a supported capability differs, rather than a new wrapper
for every model version. Controller, ownership, persistence and failure behavior
belongs in the deterministic unit/integration suites.

## Claude Messages

The Claude suite exercises the production direct Anthropic and Azure Foundry services and tool
loops against real endpoints. Each selected model runs completed text, streamed text and both
forms of tool continuation, each supported `xhigh` or `max` effort, and one compaction case around
a tool exchange. The test checks that compaction retains the entire assistant turn, including
any signed thinking blocks, and its matching tool result. The only tool returns a synthetic
marker and has no external effects.
Requests must use API version `2026-10-21` and omit sampling parameters.

Set `GAIA_CLAUDE_ACCEPTANCE_TARGETS=anthropic,azure`, or select just one target. Direct calls need
`ANTHROPIC_API_KEY` and comma-separated catalog identifiers in `GAIA_ANTHROPIC_ACCEPTANCE_MODELS`
(for example, `claude-opus-5-6,claude-sonnet-5-6`). Foundry calls need `AZURE_FOUNDRY_PROJECT_ENDPOINT`,
`AZURE_FOUNDRY_PROJECT_API_KEY` and comma-separated built-in template identifiers in
`GAIA_AZURE_CLAUDE_ACCEPTANCE_MODELS` (for example, `claude-opus-5-6,claude-sonnet-5-6`). These cases assume
the Foundry deployment name matches its template identifier. Check the
[hosting and retention requirements](../../../../../docs/docs/core-concepts/llms.md#claude-opus-56-and-sonnet-56)
before running Opus 5.6.

Set `GAIA_CLAUDE_PROVIDER_OUTPUT_DIRECTORY` to an absolute private directory, then run
`yarn test:provider-acceptance --grep "Claude Messages"` with the opt-in flag enabled. SDK retries
are disabled, each test has a deadline, and the persistent ledger reserves before every request.
Each model normally needs 9 to 11 requests, depending on which of `xhigh` and `max` it supports, so four
models can need 44. A new directory permits 32 total requests by default: set
`GAIA_CLAUDE_ACCEPTANCE_REQUEST_LIMIT=44` before the first request of a fresh evidence directory. The ceiling
is stored when the ledger is created, and raising the variable later does not enlarge an existing ledger. Preserve
the ledger between reruns. The suite does not read `.env` files or persist credentials or replies.
For a larger model matrix, plan separate provider/model cohorts with their own evidence directories
before running them; retain every ledger and do not reset one to retry an exhausted cohort.
The text cases verify a marker supplied only through system instructions. For models with
summarized thinking, including Opus and Sonnet 5.6, the suite checks for adaptive thinking
and summarized display on chat requests. It also checks that requests never force tool choice.
It qualifies the provider adapters and tool loops; HTTP authentication, durable approvals and
conversation recovery have separate deterministic integration coverage.

## Video generation

The video suite exercises the production Google adapter, including its worker,
installed Interactions SDK, bounds and MP4/ffprobe validation. Set
`GOOGLE_AI_API_KEY`, `GAIA_VIDEO_PROVIDER_OUTPUT_DIRECTORY` and the opt-in flag.
`GAIA_VIDEO_PROVIDER_CASES=text,references` selects both text generation and
first/last-frame input; the default is `text` only. It requires Node 24 and
ffprobe. Use `yarn test:provider-acceptance --grep "Google Omni"` from the root.

Each selected case makes one billable creation attempt. The persistent budget
in that evidence directory permits at most two requests, reserves before
creation, and never automatically retries failures or uncertain outcomes. An
existing exhausted budget must not be reset to obtain more requests. Output
MP4s and credentials stay outside Git. Automated MP4 validation does not prove
physical audio quality or detailed reference fidelity.

Muse Video 2 is independently gated. Set `META_API_KEY`, `GAIA_RUN_MUSE_VIDEO_ACCEPTANCE=true`
and `GAIA_VIDEO_PROVIDER_OUTPUT_DIRECTORY` to an absolute private path. Run
`yarn test:provider-acceptance --grep "Meta Muse Video 2"` to request one four-second MP4.
Optionally set `GAIA_MUSE_VIDEO_FOLLOW_UP=edit` or `extend` to submit the result as
the source for a second four-second render. The same two-request budget applies.
Source clips require ffprobe and may require FFmpeg.

API authentication, ownership, approvals, concurrent execution, saved-history
recovery and original-byte delivery are provider-free coverage in
`test/integration/videos/VideoHttp.integration.test.ts`. This suite creates and
stops its own loopback backend with disposable SQLite/filesystem state and
synthetic video. It requires ffmpeg/ffprobe (missing executables report pending
tests), blocks external fetches and never reads normal application credentials.
