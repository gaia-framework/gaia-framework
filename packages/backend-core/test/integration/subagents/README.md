# Subagent integration tests

These suites start disposable GAIA backends and use deterministic providers. They do not make
paid model requests. Run commands from the repository root with the supported Node version and
installed Yarn dependencies.

Build the runtime dependencies first:

```bash
yarn build:backend-dependencies
yarn workspace @gaia-framework/action-executor-core build
yarn workspace @gaia-framework/local-agent build
```

The normal `yarn workspace @gaia-framework/backend-core test:integration` command discovers the
standalone cases. PostgreSQL/Redis cases are opt-in and require a running Linux Docker engine.
The fixtures bind new containers to loopback and remove only their generated resources.

The scenario suites are grouped separately from their fixture implementations:

| Directory | Contracts under test |
| --- | --- |
| `execution/` | Admission budgets, usage migrations, parallel children and worker retention |
| `http/` | Authenticated HTTP ownership and service-admitted voice approval/admission |
| `progress/` | Report publication, outbox delivery and retained worker progress |
| `recovery/` | Duplicate delivery, parent joins, lease fencing and process replacement |
| `scheduling/` | Multiuser fairness and concurrent capacity claims |

These cover distinct integration boundaries; a similar fixture or filename does not
make a lease-race regression interchangeable with an HTTP authorization check.

The `support/` modules are grouped by responsibility:

| Directory | Responsibility |
| --- | --- |
| `backend/` | Disposable processes, distributed resources, users, policy and cleanup |
| `barriers/` | Owned synchronization and controlled recovery boundaries |
| `diagnostics/` | Bounded snapshots, recovery metadata and sanitized evidence |
| `longevity/` | Persisted longevity state, SQL observations and workspace receipts |
| `providers/` | Synthetic providers, fixture execution and explicit live-provider settings |
| `ui/` | Explicit client-preview fixture entry points and selection |
| `voice/` | Scripted speech and service-admitted voice tasks |

Pure helper regressions live in `test/unit/tooling/`; local file, socket and
SQLite helper integrations live in `test/integration/tooling/`. The support tree
contains no discovered `*.test.ts` files. Keep the backend integration suites
when they prove separate contracts: HTTP ownership, lifecycle and retention,
parallel admission, progress delivery, lease fencing and process recovery.
Provider-free harness checks complement those journeys and do not replace them.

To run the multiuser scheduling and concurrent database-claim checks:

```bash
GAIA_TEST_SUBAGENT_DISTRIBUTED=true yarn workspace @gaia-framework/backend-core exec mocha \
  --import=tsx --no-config --timeout 900000 \
  test/integration/subagents/scheduling/SubagentMultiuserLoad.integration.test.ts \
  test/integration/subagents/scheduling/SubagentSchedulingClaims.integration.test.ts
```

The load suite checks five independently authenticated users with two parent tasks each. One
campaign runs 100 mixed-duration child assignments through ten shared slots, including an
exact-user override, a late arrival and an ordinary Run while delegated capacity is full. A
separate campaign holds 100 child provider calls simultaneously, twenty per user, and verifies
that a 101st accepted child stays queued through multiple scheduling cycles until capacity
returns. These are controlled backend-capacity checks, not vendor throughput benchmarks.

The claim test races eight independent PostgreSQL connections. It verifies system/user limits,
approval-held reservations, concurrent terminal reconciliation, repository replacement, lower
configuration limits and migration rollback/reapplication.

Other suites cover ordinary and legacy chat, delegation, follow-ups, approvals, ownership,
budgets, cancellation, retention and process replacement. Real-provider and spoken acceptance
remain under `test/acceptance/`; they require their explicit acceptance configuration.

## Progress and reuse across parent tasks

`SubagentProgress.integration.test.ts` checks durable worker reports and explicit
parent updates before a child completes. It then restarts the backend, assigns
the same worker another task under a new parent Run, and verifies retained
context, assignment lineage and the original parent's completed state.

```bash
GAIA_TEST_SUBAGENT_DISTRIBUTED=true yarn workspace @gaia-framework/backend-core exec mocha \
  --import=tsx --no-config --timeout 900000 \
  test/integration/subagents/progress/SubagentProgress.integration.test.ts
```

Omit the flag for SQLite/standalone only. The distributed case uses disposable
PostgreSQL and Redis containers and the actual BullMQ execution queues. Its
synthetic provider barrier holds a child until the test has observed the parent
update, then releases it. The barrier is test-owned and cannot be enabled for
live-provider inference. It catches recovery starvation when a child occupies
the only interactive worker slot.

The same suite also runs three concurrent children with two reports each. A
parent gate collects the first three reports into one batch; subsequent gates
release one report separately and two together. Assertions compare report sets
and provenance rather than simultaneous arrival order, check task-attributed
inline updates before completion, replace the backend/worker while all children
remain held, replay persisted events, and release one child before its siblings.

For an authenticated client preview, run the maintained
`support/ui/StartSubagentUiFixture.ts --retained-progress` with Node 24 and
`--import tsx`. It prepares three completed tasks sharing one idle worker: two
typed tasks and a service-admitted saved Live task, with three reports and parent
updates. The saved result has canonical `task_result` voice metadata and its task
is linked to the saved session. This exercises native history rendering without
a voice-provider connection or audio. Private sign-in metadata is printed as a file
path, never as credentials; use its API base for the candidate client. Use
`localhost` for both browser and API when serving the frontend at port 5396.
This fixture expires after four hours and does not contact a model vendor.
