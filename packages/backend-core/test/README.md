# Backend test ownership

Use Node.js 24 and the repository's Yarn release. Tests belong to the package
whose behavior they protect; they are not production startup dependencies.

| Directory | Purpose | Default execution |
| --- | --- | --- |
| `src/**/*.test.ts`, `test/unit/` | Pure policies, validation and helper regressions | `yarn workspace @gaia-framework/backend-core test:unit` |
| `test/integration/` | Components working together: local sockets, disposable files and database adapters | `yarn workspace @gaia-framework/backend-core test:integration` |
| `test/acceptance/` | Controlled end-to-end recovery/limit qualifications, real-provider contracts and isolated releases | Explicit opt-in commands only |
| `test/acceptance/*/support/` | Typed evidence policies shared by acceptance drivers and offline tests | Covered by unit/integration suites |
| `test/acceptance/*/fixtures/` | Synthetic audio, isolated provider adapters and fault injection | Only when a test requests them |

An integration test proves cooperating components work in a controlled
environment. An acceptance test checks a complete journey against an isolated
deployment, provider or client. Some use scripted providers but still require
an explicit frozen candidate and process-replacement or extended-limit runs.
Provider credentials, hardware, elapsed qualification time and human listening
make these journeys unsuitable for ordinary CI tests.

Mocha discovers only `*.test.ts`. Acceptance entry points use `.acceptance.ts`;
importing an offline test must not start a provider or deployment journey.
The integration configuration excludes `test/unit/`, so cases run once.

The backend unit command runs the `node:test` files first, each in its own
process, then runs the Mocha suites. When adding a `node:test` unit file, list
its package-relative path under `ignore` in `.mocharc.json`. The native runner
reads that same list. To run just those files, use
`yarn workspace @gaia-framework/backend-core test:unit:native`.

The presence cluster regression at `test/integration/presence/RedisUserSessionPresence.integration.test.ts`
requires `GAIA_TEST_REDIS_CLUSTER_URL` pointing to a disposable Redis Cluster node
owning all slots. It first proves cross-slot commands are rejected, then checks
atomic presence updates, stale-sequence rejection, user isolation and removal.
CI starts and removes its own cluster-enabled container for this test. Never point
this fixture at a production Redis service.

Keep tests for the acceptance harness separate from its executable fixtures.
Pure configuration, state transitions, input validation and evidence policies
belong in `test/unit/tooling/`. Helpers that cooperate with local files, SQLite,
sockets or child processes belong in `test/integration/tooling/`. These tests
use synthetic input and stub transports; they do not authorize a live campaign.
Subagent behavior exercised through the backend remains in
`test/integration/subagents/`, including lease fencing and process recovery.
The support directory contains reusable fixture modules, not discovered suites.

Use behavior names for maintained suites: `RunQualificationPolicy`,
`RunCompactionCalibration`, `RunLiveRequestBudget` and
`RunExecutionSessionFactory` describe the contract under test. Keep `durable`
when it identifies persisted state or recovery behavior. The qualification
drivers retain their existing `GAIA_*UNIFIED*` environment keys, provider IDs,
scenario markers and receipt formats for compatibility with frozen handoffs;
renaming a TypeScript file does not invalidate earlier evidence.

Current qualification entry points under `acceptance/` are:

| Current file | Archived name |
| --- | --- |
| `runs/RunExecution.acceptance.ts` | `UnifiedRunExecution.acceptance.ts` |
| `runs/RunEndurance.acceptance.ts` | `UnifiedRunEndurance.acceptance.ts` |
| `runs/RunProvider.acceptance.ts` | `UnifiedRunProvider.acceptance.ts` |
| `voice/RunEndCall.acceptance.ts` | `UnifiedRunEndCall.acceptance.ts` |

Historical engineering records retain the commands used for their frozen
revisions. Use these current paths when intentionally qualifying a new revision;
do not relabel an archived receipt as a run of the renamed source.

From the repository root, `yarn test:voice-acceptance-support` is a focused,
provider-free command for voice evidence policies and local transport fixtures.
The regular backend unit and integration commands also discover these tests.
`yarn workspace @gaia-framework/backend-core typecheck:tests` checks their
TypeScript. No `.mts` files or separate Node test runner are needed for these
regressions.

Maintained test sources, fixtures and shared policies are TypeScript, checked
with the strict test compiler. JavaScript allowances are no longer necessary.
Do not add model-specific wrappers, one-off investigation drivers or native UI
campaigns here. Client UI automation belongs to the client repository. Keep a
scenario only when it protects a supported contract and has a reproducible
setup, bounded execution and meaningful assertions.

Provider tests are parameterized by capability; see
[provider acceptance](acceptance/providers/README.md). Storage upload crash
recovery and simulated image continuation run in `test/integration/storage/`.
The existing Azure storage integration remains opt-in for its configured
environment. Kubernetes deployment, routing and upgrade recovery retain their
separate explicit release gate.

Keep acceptance scenarios that protect supported behavior and have documented
setup, bounded execution, owned fixtures and meaningful assertions. Remove
standalone investigation probes after retaining their findings. Keep raw audio,
credentials, local accounts and detailed trial evidence outside Git. Synthetic
captions and playback counters do not prove physical audibility or complete
spoken delivery.

## Built-backend fixtures

The isolated video HTTP fixture consumes the built backend, so run `yarn build:backend`
before its integration suite. Its child uses Node 24's native stripping of erasable
fixture types, with runtime classes imported from `build/` consistently. Do not attach
a global TypeScript loader to that built graph or mix source and built runtime classes.
The original 90-second readiness deadline covers imports, preparation and listener startup.
Telemetry's disabled-consumer regression separately rejects loading optional SDKs;
the enabled OTLP delivery suite explicitly preloads them before testing signal export.

## PostgreSQL integration

### Subagent execution profiles

The subagent HTTP suite runs SQLite standalone execution by default. Its
distributed profile starts disposable PostgreSQL and Redis containers and needs
a working Docker daemon. Enable it explicitly on a host with Docker:

```sh
GAIA_TEST_SUBAGENT_DISTRIBUTED=true yarn workspace @gaia-framework/backend-core exec node --import tsx \
  ../../node_modules/mocha/bin/mocha.js --no-config \
  test/integration/subagents/http/SubagentHttp.integration.test.ts --exit
```

Build the backend first with `yarn build:backend`. The main workflow enables this
profile in its host test job. Container image builds keep the default standalone
profile because their build stage has no Docker daemon. An explicitly enabled
distributed test fails if Docker or either fixture cannot start; it does not
silently substitute standalone execution. Each fixture owns and removes its
containers and temporary data.

`SubagentParallel.integration.test.ts` proves provider-call overlap with a held
entry barrier in both profiles. It gives the distributed worker concurrency 3
through the existing interactive/recovery settings and keeps the root cap at 2:
two child providers must enter before either releases, while a third stays queued.
It then releases all calls and verifies their results and one parent completion.
This uses synthetic inference and makes no paid provider requests.
The second parameterized cohort explicitly raises only its test root concurrency
and total-worker limits to 10 and queue capacity to 11. All ten provider calls
must enter while none can exit. Per-Run releases then stagger their completions;
the parent must wait for the remaining calls, and final root active slots must be
zero with exactly ten admissions and results. These controlled releases prove
overlap and joining independently of vendor latency.

`runs.subagents.maxConcurrent` limits active assignments under one root Run.
Distributed execution also needs available global queue capacity, controlled by
`RUNS_INTERACTIVE_WORKER_CONCURRENCY`, `RUNS_RECOVERY_WORKER_CONCURRENCY` and worker
replicas. The queue concurrency defaults remain 1; admitting two children alone
does not prove their provider requests overlap. Brief queued states can also
reflect the dispatch interval or preparation before either provider starts.

### Persistence and migrations

The `build` job in `.github/workflows/main.yml` runs all
`test/integration/persistence/*Postgres.integration.test.ts` suites against a
disposable PostgreSQL 18 service with pgvector. Its environment lists the explicit
suite opt-ins. These tests do not require provider credentials.

Always use a disposable database: several existing suites create and remove
tables in the supplied database. Never point them at a development or production
database containing retained data. `POSTGRES_DATABASE_URL` is the host for suites
using separate connection settings; `POSTGRES_INTEGRATION_DATABASE_URL` is a full
connection URI for the suites that use it. Set both to the same test instance.

To run just the full migration and vector-search checks from the repository root:

```sh
POSTGRES_INTEGRATION_DATABASE_URL=postgresql://postgres:TEST_PASSWORD@127.0.0.1:5432/gaia_test \
GAIA_RUN_POSTGRES_MIGRATION_TESTS=true \
yarn workspace @gaia-framework/backend-core exec node --import tsx \
  ../../node_modules/mocha/bin/mocha.js --no-config \
  test/integration/persistence/MigrationsAndVectorsPostgres.integration.test.ts --exit
```

This suite creates and removes its own database, so the test role needs `CREATEDB`
and permission to install `vector` and `uuid-ossp`. It applies the production
migrations twice, checks that no migrations remain pending, and exercises all
three supported vector-distance metrics through `KnexEmbeddingsDao`.

See the [PostgreSQL upgrade guide](../../../docs/docs/deployment/postgresql.md)
for installation and existing-data migration. Database compatibility tests do
not replace restoring and validating a backup of the deployment being upgraded.

See [voice acceptance](acceptance/voice/README.md) for SDK/socket/provider
journeys and [Kubernetes acceptance](acceptance/kubernetes/README.md) for
isolated deployment and recovery checks. Build preparation and local media
setup remain under the repository's `scripts/` directory.
