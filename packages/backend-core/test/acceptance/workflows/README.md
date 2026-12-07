# Workflow deployment acceptance

## Cross-client draft editing

Build the React app into `apps/frontend/build`, then run `node --import tsx test/acceptance/workflows/authoring-roundtrip.acceptance.mts` from `packages/backend-core`. Puppeteer uses its installed Chrome browser or the executable at `PUPPETEER_EXECUTABLE_PATH`. The test serves the production React assets on a private loopback port and starts a disposable SQLite GAIA instance.

The Node SDK creates a draft, the stock React designer saves a step label, and a GAIA chat Run uses the registered `get_workflow` and `update_workflow` tools to edit that saved revision. The test checks revision numbers, both labels, graph edges and node positions, and reads the result back in the designer. A deterministic local model supplies the tool calls.

## Execution and deployment

The authenticated HTTP test creates and publishes a decision workflow, starts a pinned version twice with one idempotency key, submits an approval, reads its output, and pages its event history. It can also run against an existing GAIA instance using the profile list in `GAIA_WORKFLOW_TEST_PROFILES`.

## Native deployment matrix

Build the backend using the repository's normal backend build. Supply a dedicated disposable loopback Redis URL in `GAIA_WORKFLOW_MATRIX_REDIS_URL` and set `GAIA_WORKFLOW_MATRIX_ISOLATED=1`. The redis-memory stage enforces native-only startup by rejecting every Temporal package import. For distributed tests also provide `GAIA_WORKFLOW_MATRIX_POSTGRES_URL` for a local PostgreSQL account allowed to create a test database and install the pgvector extension.

From `packages/backend-core`, run the package script `test:workflow-native-deployments`. The runner starts API and worker processes, provisions a new SQLite file or PostgreSQL database per deployment, and prints its log directory. It uses isolated test credentials and synthetic workflow data. Keep Redis dedicated to this runner because GAIA's queue names are shared within a Redis database.

For the bundled PR-review example, set `GAIA_WORKFLOW_REVIEW_ACCEPTANCE=1` and run `node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config test/acceptance/workflows/watcher-review.acceptance.ts` from `packages/backend-core`. This starts an isolated SQLite GAIA API and worker. A local model reviews a fixture patch and GitHub transport records approved comments in the temporary directory.

The canonical review and upgrade fixtures keep their Temporal workers running until the service acknowledges completion. GAIA can persist the final step before Temporal records its closing workflow task. A custom harness that disposes its worker and database should also wait for the exact Temporal runs to close. On fixture failure, the bundled harnesses use the isolated database’s start records and verify the task queue before terminating an abandoned run.

| Stage | Database | Dispatch | Recovery check |
| --- | --- | --- | --- |
| `redis-memory` | SQLite | Redis enabled, memory queue, inline scheduler | Completes through the API |
| `redis-bullmq` | SQLite | Redis and BullMQ, dedicated scheduler | Accepts a decision with the worker stopped, then resumes on a replacement |
| `distributed` | PostgreSQL | Separate API and scheduler, Redis and BullMQ | Accepts a decision with the worker stopped, then resumes on a replacement |

Set `GAIA_WORKFLOW_MATRIX_STAGES` to a comma-separated subset to run individual stages, and `GAIA_WORKFLOW_MATRIX_PORT` to change the HTTP port (default 46211). The scheduler uses the next port. Each dedicated run checks that the API admits the command once while the worker is offline and the replacement finishes the original execution. Process logs and SQLite evidence remain under the printed temporary directory. A successful distributed run removes its temporary database.

The review acceptance accepts `GAIA_WORKFLOW_REVIEW_PROFILE=native|temporal-self-hosted|temporal-cloud`. Temporal modes require the selected service's `WORKFLOWS_TEMPORAL[_CLOUD]_ADDRESS`, `NAMESPACE`, and applicable credentials. The test allocates a unique task queue. Each case sends manual and per-item Watcher admissions through a GAIA agent Run and exact tool approval. The real Octokit client posts to an isolated HTTP destination on loopback. The reviewer and GitHub data are deterministic fixtures.

Set `GAIA_WORKFLOW_LARGE_ACCEPTANCE=1` on the public HTTP suite to add the 37-step parent with a pinned nested parallel stage and a bounded for-each join. Each selected runtime must return all six child outputs in order.

## Branching examples on a running GAIA instance

From `packages/backend-core`, run `node --import tsx test/acceptance/workflows/branching.acceptance.mts`. Use a dedicated owner with workflow authoring rights. Set `GAIA_WORKFLOW_TEST_API` to the API root ending in `/api/v1/`, `GAIA_WORKFLOW_TEST_ORIGIN` to its allowed browser origin, and `GAIA_WORKFLOW_TEST_EMAIL` and `GAIA_WORKFLOW_TEST_PASSWORD` to the test login. The default matrix includes native, Temporal Self-Hosted and Temporal Cloud. `GAIA_WORKFLOW_TEST_PROFILES` selects a comma-separated subset.

The runner creates three named examples and five reusable component workflows through GAIA’s public API. Subsequent runs reuse matching published definitions and fail if an existing name has different content. Set `GAIA_WORKFLOW_EXAMPLE_PREFIX` to create a separate collection. The published examples stay in the owner’s library. All three use uncollapsed layouts and operate on local synthetic data. Each output line records the actual workflow and execution IDs for inspection.

| Published example | Paths and assertions per engine |
| --- | --- |
| Grant review · Intake, panel and award | Five cases cover incomplete applications, both merit branches and both panel decisions. The panel collects a budget result alongside a bounded iteration over three references. Checks cover child version pins, parent and occurrence IDs, ordered outputs and duplicate signal delivery. |
| Shipment planning · Carrier race and exceptions | Three cases cover early customs hold, domestic standard service after a timer, and express service. The express route accepts the first quote and confirms that the other admitted execution has a single durable cancel command and reaches its terminal state. |
| Regional delivery · 128 service routes | Seven binary decisions select among 128 promises in a 256-node definition. Three executions traverse the first, mixed and last routes and verify their intermediate decisions. Public validation rejects a connected 257-node draft. |

For every case the runner compares the final output, ordered transition history and set of completed occurrences. To try a case in the designer, copy its named input from `branching.acceptance.mts`. The grant panel waits for the business decision on the occurrence. The carrier race never calls a shipping service.

Set `GAIA_WORKFLOW_NOTIFICATION_ACCEPTANCE=1` to publish a notification workflow and verify that each selected runtime delivers an inbox message pointing to its own execution. Use a disposable owner with workflow push disabled.

The restore and fault qualifications exercise a loopback write before dispatch, after the destination commits, after the SQL receipt commits, and after step completion. Use a disposable database and an isolated Temporal task queue. Inspect the counts recorded at the destination and the GAIA occurrence before reconciling an uncertain write.

Run `node --import tsx test/acceptance/workflows/faults.acceptance.mts temporal-cloud` from `packages/backend-core` with the Temporal Cloud connection environment configured. The test generates a unique task queue, starts a loopback receiver and takes a SQLite backup while the receiver holds an acknowledgment. It restarts the GAIA worker with writes suspended, reconciles its restored occurrence against the destination receipt and verifies that the same managed Temporal run completes. The final JSON records the queue, run ID, terminal receipt hash and destination write counts. The self-hosted test also restores its private Temporal database.
