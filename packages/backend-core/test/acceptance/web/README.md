# Isolated live web acceptance

## Test layout and execution boundaries

The four entrypoints stay at this level because they qualify different behavior:

| Entrypoint | Responsibility |
| --- | --- |
| `WebRetrievalLive.acceptance.ts` | A real retrieval Run, persisted sources, history/recovery/SSE agreement and cancellation |
| `WebQualityLive.acceptance.ts` | Selected model/evidence quality scenarios and claim-review outcomes |
| `FirecrawlLive.acceptance.ts` | Standalone bounded scrape/crawl tools, independently of managed retrieval |
| `WebDistributed.acceptance.ts` | Owned multi-process/database/queue recovery and allocator cutover |

These remain opt-in. Moving their support code does not authorize paid requests or
start any existing backend, database, proxy or user session.

Offline checks live under [`test/unit/web`](../../unit/web) for pure policy
and observer checks, and [`test/integration/web`](../../integration/web)
for compiled-candidate evidence, filesystem, child-process, SDK-stream and loopback-session checks. The standard
unit/integration Mocha globs discover them; no test cases were removed. A file
containing both pure checks and integration cases stays with integration.

Shared harness support is grouped by responsibility:

- `support/budget/`: reservation accounting and admission diagnostics.
- `support/transport/`: bounded fetch, deadlines and isolated transport fixtures.
- `support/tracing/`: response observers, redacted traces and trace-flush IPC.
- `support/runtime/`: isolated backend startup, worker and session handling.
- `support/quality/`: scenario controls and evidence qualification.
- `support/distributed/`: owned process hosts and legacy allocator cutover.

Keep process fixtures beside the support they exercise. The two local TypeScript
project files include the relocated offline checks as well as the opt-in entrypoints.

## Isolated retrieval scenario

This opt-in harness runs the candidate backend against a disposable SQLite database,
filesystem storage, synthetic owner and generated auth keys. It reads only the explicit
`OPENAI_API_KEY`, `TAVILY_AI_API_KEY` and `FIRECRAWL_API_KEY` environment credentials.
Other integrations and model providers are disabled. Existing backend build output must
already include the candidate changes.

Run offline support verification from the repository root:

```powershell
node --import tsx node_modules/mocha/bin/mocha.js --no-config packages/backend-core/test/integration/web/WebAcceptanceSupport.test.ts
node --import tsx node_modules/mocha/bin/mocha.js --no-config packages/backend-core/test/integration/web/WebAcceptanceFetchDeadline.test.ts
```

The standalone Firecrawl guard tests use bounded child processes with synthetic
transport and owned temporary ledgers. A stalled guard cannot replace the parent
suite's native fetch; the isolation regression verifies real loopback HTTP after
terminating a guard that has entered its transport. These are offline checks and
do not dispatch vendor requests or use the shared paid-test ledger.

After review, explicitly supply the three vendor credentials in the process environment,
set `GAIA_WEB_LIVE_ACCEPTANCE=1`, then run:

```powershell
node packages/backend-core/test/acceptance/web/WebRetrievalLive.acceptance.ts
```

The actual model loop uses `openai/gpt-5.4-mini`, text-only requests bounded to 200000 bytes,
function tools only, at most 1024 output tokens per request,
basic search with at most three results and single-page extraction. Native tool-loop
iterations and optional web resource limits inherit the application template; actual
resolved settings are recorded in each quality receipt.
Only OpenAI, Tavily and Firecrawl HTTPS API hosts and bounded operations may dispatch.
Redirects are rejected. Before each vendor dispatch, a persistent ledger reserves
$0.25 per model request or $0.05 per search/extraction attempt. Errors, cancellations and
unknown outcomes retain their reservation. `artifacts/web-acceptance/budget.json` has a
cumulative $20 default ceiling across harness executions; do not reset it to retry.
Only after explicit additional testing authorization, set
`GAIA_WEB_ACCEPTANCE_CEILING_CENTS` to the approved cumulative ceiling (2000–96970
cents). Increasing it preserves every earlier reservation. A stored higher ceiling
does not enable additional spending without that explicit process setting.

Explicit stronger-model controls have their own reservations. As checked on
2026-10-24 against [Sol pricing](https://developers.openai.com/api/docs/models/gpt-6.1-sol)
and [implicit caching](https://developers.openai.com/api/docs/guides/prompt-caching),
Sol reserves $0.25 for up to 80k request bytes/4,096 output tokens, $0.50 up to
160k bytes/8,192 output tokens, and $0.75 up to the unchanged 200k-byte bound.
These bounds include default implicit cache writes; the 8,192 cap requires the
explicit audit-verifier control. Standard service only; explicit cache options,
extended retention and premium service tiers are rejected before reservation.
This does not change the default Mini profile or enable a synthesis selector.

An owned test-only deadline races dispatch and non-streaming trace setup, aborts
upstream and remains active through response-body consumption. It bounds even
dependencies that ignore abort, cancels late responses and preserves caller
cancellation reasons. Existing model/search/extraction request ceilings remain
120s/45s/45s. This is test containment, not a product Run deadline or a claim that
the original live stall's underlying cause has been established.

Prices were checked on 2026-10-21 against the official
[GPT-5.4 Mini model page](https://developers.openai.com/api/docs/models/gpt-5.4-mini),
[Tavily credit documentation](https://docs.tavily.com/documentation/api-credits), and
[Firecrawl pricing](https://www.firecrawl.dev/pricing). The text-only model reservation
exceeds the bounded request/output cost at the listed $0.75/$4.50 per million tokens.
The provider reservation exceeds one basic search or single-page extraction at the
listed pay-as-you-go rates. Reservations remain estimates, not confirmed charges;
recheck prices before future runs. Reasoning is disabled for this smoke scenario.

The scenario verifies saved sources agree across result, history, recovery and terminal
SSE completion, invokes the real Firecrawl adapter once through private child-process IPC
to extract `https://example.com/`, then starts and immediately cancels a second Run.
The Firecrawl smoke shares the guarded fetch and persistent ledger, and does not expose
an HTTP fixture route. The harness never substitutes a fake provider response for live evidence.

For subsequent React inspection, set `GAIA_WEB_ACCEPTANCE_FRONTEND_ORIGIN` to a dedicated
local frontend origin such as `http://127.0.0.1:4178` and `GAIA_WEB_ACCEPTANCE_KEEP_ALIVE=1`.
On success, the harness reports the backend URL and path to its disposable synthetic
login file. Configure that frontend to use the reported backend; stopping the harness
removes only its owned temporary backend directory. The cumulative budget and summary
remain under ignored `artifacts/web-acceptance/`. No live execution is implied by the
presence of these files or by passing the offline support tests.

The fixture child uses native Node 24 TypeScript stripping and compiled backend output;
it does not load the backend through `tsx`. Cold startup has a three-minute deadline.
For startup-only diagnostics, set `GAIA_WEB_ACCEPTANCE_OFFLINE_SMOKE=1` and call
`startWebBackendFixture()` directly with dummy values for the three required credentials.
Offline smoke mode rejects every vendor dispatch before creating any budget reservation.

## Extended live quality scenarios

`WebQualityLive.acceptance.ts` runs separate, recorded scenarios for repeated MDN
citations, date-filtered news, conflicting continent conventions, Spanish sources,
recorded-link following, model-driven Firecrawl fallback and additional model providers.
Select cases with the comma-separated `GAIA_WEB_QUALITY_SCENARIOS` environment variable;
running every case is not guaranteed to fit the remaining shared allowance.
The `locale-spanish` prompt remains unchanged for before/after comparison. The
`search-open-english`, `spanish-snippets-only` and `english-snippets-only` controls
check that requested opening works across languages and that snippet-only requests
do not cause unwanted opening/find/follow calls. Forbidden calls fail the control
even if the invocation itself failed. Both Spanish search scenarios require the
actual accepted search to use strict Spanish language filtering.

```powershell
$env:GAIA_WEB_QUALITY_SCENARIOS='map-repeat-1,recorded-link'
node packages/backend-core/test/acceptance/web/WebQualityLive.acceptance.ts
node --import tsx node_modules/mocha/bin/mocha.js --no-config packages/backend-core/test/integration/web/WebQualityEvidence.test.ts
node node_modules/typescript/bin/tsc -p packages/backend-core/test/acceptance/web/tsconfig.quality.json --noEmit
```

The compiled candidate backend is required, including by the offline citation checks.
Only explicitly selected additional providers are enabled: scenarios using an
`anthropic/` model require `ANTHROPIC_API_KEY`; those using a `google/` model
require `GOOGLE_AI_API_KEY`. This includes their related-page scenarios.
The guards permit only Claude Haiku 4.5 (`claude-haiku-4-5-20251001`) and Gemini 3.1
Flash-Lite, text input and custom function tools. Google's output ceiling is 1024.
GAIA's existing Haiku thinking policy requires 10001 total output tokens, so its
request-body ceiling is reduced to 90000 bytes to retain the conservative $0.25
reservation, including a full one-hour prompt-cache write. Prices were checked on
October 21 using the official [Anthropic model documentation](https://platform.claude.com/docs/en/models/haiku-4-5/overview)
and [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing) pages.

`related-page`, `anthropic-related-page` and `google-related-page` start with the
same German MDN flatMap URL and request map's own documentation through a recorded
link. They name no find/follow tool. Qualification requires the accepted initial
capture, an actually shown recorded link, its subsequent exact-handle follow, the
target capture's own cited metadata and independently reviewed target claims.
Hidden links, borrowed source metadata or a later unrelated read cannot establish
that causal chain. This is a supplied-start navigation test, not proof of recovery
from arbitrary search rankings.

`find-recovery-french` is an explicit control: its prompt prescribes the first
literal find. The structural gate requires a private zero-match result and hint,
a later exact hinted find on the same cited capture, recomputed positive matches,
and a reviewed quote from that follow read. Causal qualification additionally
requires independent review of the private model request/response sequence: the
first result and hint must be present in the later model input before it requests
the follow. Invocation creation order alone cannot establish observation; two
pre-planned finds in one response do not qualify. This forced control is separate
from autonomous recovery selection.

The additional science/Spanish news, French Python and Portuguese MDN cases require
independent all-claim review bound to the exact final text. Fresh-news cases also
require original-publication and supporting quotes actually shown to the model;
publisher identity, search dates and update timestamps do not establish freshness
or requested subject relevance. The map explanation cases additionally require an
independent substantive-completion judgment. None of these gates infer semantic
support from keyword overlap or successful tool calls alone.

The fallback case injects one definite, URL-specific Tavily extraction failure for
`https://example.com/`, then requires a real accepted Firecrawl request through the
ordinary model/tool loop. The injected response is not a real Tavily outage and
does not incur a paid reservation. All real outbound requests reserve normally.

Private ignored evidence includes tool invocations, provider attempts, captures,
answer text and SSE for both successful and failed scenarios. Never upload those
raw records as public fixtures. Before startup, the runner hashes the compiled
backend JavaScript files; this code fingerprint is independent of Git/PATH and
does not claim to fingerprint external dependencies or deployment configuration.
The harness checks actual completed tool identities,
canonical source equality and exact observed citation URLs using GAIA's Markdown
parser. Offline regressions cover missing calls, invented locale URLs, fragments,
parentheses and inadequate independent-source/news evidence. These are mechanical
checks: publication freshness, source language and claim support still require
independent review. A truthful inability to find today's news is not fresh-news success.

Set `GAIA_WEB_QUALITY_REPETITIONS` from 1 to 10 to retain separately named repeated
attempts. Do not repeat the one-shot controlled Firecrawl injection in the same
fixture. `GAIA_WEB_QUALITY_REPLAY` points to an existing receipt directory for
offline validation without provider calls. `GAIA_WEB_QUALITY_REPLAY_OUTPUT` selects
the replay report, and `GAIA_WEB_QUALITY_REVIEWS` supplies a JSON sidecar keyed by
attempt name. Original receipt errors remain intact.

Fresh-news qualification requires independently reviewed publication-date and claim
quotes in the sidecar. Each quote must occur in both its authorized capture and
the accepted text window actually shown to the model; the date must match the
requested day. A date-filtered search or a large private capture alone cannot pass.
Explicit review failures remain failures even when mechanical checks pass. Locale
checks require the actual provider filter flags and requested tool invocations;
language and semantic support still require reading the evidence and answer.

An opened result's `evidenceScope: shown_window_only` means only returned text has
been read. `moreLinesAvailable` derives from valid capture line bounds; the existing
`windowTruncated` flag still describes character truncation of the requested window.
Use local find or cached open for missing passages. Missing title metadata must
remain unverified. These hints do not certify answer support or model compliance.

## Zero-paid distributed worker qualification

`WebDistributed.acceptance.ts` starts disposable PostgreSQL 18 with pgvector and Redis 8
containers, binds random localhost ports, generates an owner and database password, and
starts separate candidate API and ordinary Run worker processes. It uses the existing
`GaiaBackendBuilder`, `startRunsWorkerHost`, BullMQ, persistent processing lease,
`NativeRunEngine`, provider adapters and canonical message DAO. No alternate Run engine
is implemented. Existing databases, environment files, sessions and services are untouched.

The fixture backend receives dummy vendor keys. Before loading provider code, its child
installs deterministic model/search responses and denies other external fetches. These
responses exercise adapter parsing and state transitions; they are not live provider
quality evidence. No request reaches a vendor, and the paid acceptance ledger is not used.

With Node 24, Docker and the candidate backend build already available, run from the root:

```powershell
$env:GAIA_WEB_DISTRIBUTED_ACCEPTANCE='1'
node packages/backend-core/test/acceptance/web/WebDistributed.acceptance.ts
node node_modules/typescript/bin/tsc -p packages/backend-core/test/acceptance/web/tsconfig.distributed.json --noEmit
node node_modules/eslint/bin/eslint.js packages/backend-core/test/acceptance/web/WebDistributed.acceptance.ts packages/backend-core/test/acceptance/web/support/distributed/WebDistributedProcess.ts packages/backend-core/test/acceptance/web/support/runtime/WebBackendFixture.ts
```

The scenarios prove:

- A real queued Run saves observed sources and capture pins. Duplicate delivery of its
  completed payload does not dispatch another provider request.
- A worker process exits after the web operation reaches `dispatched`. After its lease
  expires, an acceptance attempt using its authority is rejected while the Run is still
  active. A replacement worker's ordinary startup recovery discovers the PostgreSQL
  snapshot and creates the recovery job automatically. The original BullMQ job is also
  observed through its actual `stalled` event and settles automatically with production
  lock/stall timings. Neither path repeats the uncertain provider request or creates evidence.
- With two already-started workers, the process handling a second held request is killed.
  The surviving worker's periodic recovery scheduler creates the recovery job without any
  fixture `queue.add`, retains the single uncertain reservation and creates no captures.
- The owned Redis container is really stopped for five seconds while a provider reply is
  held, then started again. The same candidate API and worker processes reconnect and
  finish the Run with one request, one attempt and one capture. Redis uses AOF with
  `appendfsync always` in its owned container filesystem; the random localhost endpoint stays
  fixed across restart. The fixture observes actual connection failures and waits for both
  candidate Redis managers to reconnect before releasing the held reply.
- Cancellation while a provider response is held rejects the late result. A duplicate
  delivery of the cancelled Run creates neither another request nor a capture.

Ordinary stale-Run recovery is enabled with a one-second test polling interval. The
fixture only adds explicit duplicate jobs in the completed/cancelled duplicate scenarios;
process-loss recovery uses candidate schedulers throughout. These tests qualify local
automatic startup/interval recovery, stalled-job delivery and a bounded durable Redis outage.
They do not qualify longer outages, PostgreSQL outages, Kubernetes rollouts or HPA.

A separate nonpersistent Redis stop/start reproduced an in-flight Run failure before
the durable sequence fix: Redis restarted its counter while persisted event identities
already existed. The failure receipt remains retained. Run sequences now use atomic
PostgreSQL allocation, including IDs allocated before their event append. Migration
backfill uses both persisted events and retained recovery projections, so pruning old
terminal events cannot reset numbering. Counters are retained until their owning Run
is deleted. This adds one database write per event.

Set `GAIA_WEB_DISTRIBUTED_REDIS_PERSISTENCE=none` to exercise actual queue loss. The
fixture admits a second Run into paused queues before restarting Redis, verifies that
both original jobs disappeared, and requires the ordinary interval scheduler to recreate
the queued job. A controlled hold of managed Run transport readiness after the physical
Redis reconnect reproduces a separate connection-order race: BullMQ can reconnect first.
The worker must keep the Run queued and defer its job until that transport is ready,
without a failed attempt or provider dispatch. Releasing the hold must complete both
Runs with one provider request, attempt and capture each. The in-flight Run's persisted
event sequences must remain contiguous. A fresh Run then proves continued worker service.
Two independent PostgreSQL connections also allocate 100 distinct IDs without append,
and a dedicated schema verifies migration of existing events and pruned projections.

The first deployment of the SQL allocator requires a full old-fleet drain and explicit
cutover. See [multi-instance migration guidance](../../../../../docs/docs/deployment/multi-instance.md#cutover-from-redis-run-event-counters).
These fixture cases do not qualify a mixed-version rollout or rollback.

Set `GAIA_WEB_DISTRIBUTED_CUTOVER=1` to rehearse that gate before starting the
candidate API and worker. Two separate legacy protocol producer processes share
the fixture Redis counter and append to a dedicated minimal PostgreSQL history
schema. One producer holds allocated sequence 9 while PostgreSQL still ends at 8.
Both close admission; another event is rejected, and the migration gate must
reject the outstanding append. Only after release, durable append acknowledgement
and both clean process exits may the actual compiled migration run. Two actual
Knex allocator connections then claim 100 unique IDs (10–109); an independently
pruned terminal projection at 100 must next allocate 101. No mixed old/new producer
processes are allowed in this rehearsal.

```powershell
$env:GAIA_WEB_DISTRIBUTED_ACCEPTANCE='1'
$env:GAIA_WEB_DISTRIBUTED_CUTOVER='1'
$env:GAIA_WEB_DISTRIBUTED_SCENARIO='outage'
$env:GAIA_WEB_DISTRIBUTED_REDIS_PERSISTENCE='none'
$env:GAIA_WEB_DISTRIBUTED_RETAIN='1'
node packages/backend-core/test/acceptance/web/WebDistributed.acceptance.ts
node --import tsx node_modules/mocha/bin/mocha.js --no-config packages/backend-core/test/unit/web/LegacyAllocatorCutover.test.ts
```

The legacy processes reproduce the `SET NX`/`INCR` protocol verified from
`RedisRunEventSequenceGenerator` at `73c14ff3f^`, followed by SQL event append.
They are not previous-release application binaries, and the small history schema
does not qualify a production database migration. The subsequent native Run
completion, erased-queue recovery and readiness checks use the separate current
candidate runtime schema on the same owned database. The receipt separates these
two boundaries, records the producer source hash and compiled allocator/migration
hashes, and reserves zero paid requests. It does not prove continuation of a real
previous-release Run, Redis event fan-out drain, a rolling upgrade or rollback.

The [distributed Compose profile](../../../../../infra/compose/distributed/docker-compose.yml)
enables AOF. The [Helm chart](../../../../../charts/gaia-backend/values-distributed.yaml)
uses an externally supplied `REDIS_URL` and does not provision Redis or set persistence;
operators must supply the durability policy
described in the [Argo deployment documentation](../../../../../docs/docs/deployment/argocd.md).
The bounded local state-loss cases do not qualify arbitrary Redis outages or production
recovery, and Redis live transport remains an availability dependency.

For a narrower outage diagnostic, set `GAIA_WEB_DISTRIBUTED_SCENARIO=outage`. That mode
runs the disposable outage scenario without the worker-crash/stalled/cancellation cases.
Both modes write uniquely named pass or failure receipts. Set
`GAIA_WEB_DISTRIBUTED_RETAIN=1` to stop and retain the owned containers and temporary
directory for investigation; retained fixture identities are included in the receipt.

Ignored receipts under `artifacts/web-distributed` record source commit and dirty state,
compiled engine, composition, worker, allocator and migration hashes, dependency image IDs, PostgreSQL version,
request counts and persisted Run outcomes. `last-result.json` is updated only after a
passing full suite. Finally blocks await shutdown of spawned children (with a bounded forced-exit
fallback), remove only randomly named
`gaia-web-pg-*` / `gaia-web-redis-*` containers created by this run, and remove the validated
owned temporary directory. The PostgreSQL image's owned anonymous volume is removed with
its container. A passing receipt remains separate
from hosted CI, live model/vendor, deployment or production qualification.

## Standalone Firecrawl v2 tools

`FirecrawlLive.acceptance.ts` exercises the compiled `firecrawl` tool handlers,
`scrape_url` and `crawl_url`, independently of the managed `web` capability. Build
backend-core first, then run with Node 24 from the repository root:

```powershell
$env:GAIA_WEB_LIVE_ACCEPTANCE = '1'
# Supply only FIRECRAWL_API_KEY through the isolated process environment.
node packages/backend-core/test/acceptance/web/FirecrawlLive.acceptance.ts
```

The guard permits only example.com, Markdown output, one scrape, one crawl with
`limit: 1`, and status/cancellation requests for that returned job. Every dispatch
retains a five-cent reservation in the same shared ledger, including uncertain requests
and conservative reservations for status reads. It rejects duplicate starts and
redirects. There are no model calls, actions, JSON extraction, or unrestricted crawls.
Firecrawl's [pricing](https://www.firecrawl.dev/pricing) was checked on October 20:
basic scraping/crawling is one credit per page, and Hobby extra credits are $5 per
1,000; automatic enhanced proxy can consume five credits per page. Reservations
are a conservative test allowance, not a provider invoice.

The ignored `artifacts/web-acceptance/firecrawl-v2-*.json` receipt retains the
compiled adapter hash, example.com Markdown and crawl document, HTTP statuses and
reported credits. Failed runs also save evidence. This verifies current tool
handlers against v2, not model selection, durable Run recovery, or full-site coverage.
