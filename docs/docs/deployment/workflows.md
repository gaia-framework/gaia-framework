# Deploying workflow runtimes

GAIA saves and publishes the same workflow definition for all three profiles. Choose the runtime when starting a run or creating a trigger. The stock configuration uses `native`. To change the default for new runs and bindings, set `WORKFLOWS_DEFAULT_PROFILE` to an enabled profile. Existing executions and bindings keep their selected runtime.

| Profile | What to run | GAIA configuration |
| --- | --- | --- |
| `native` | The existing GAIA runtime and SQL store | Default |
| `temporal-self-hosted` | A private Temporal service and its persistence stores | Set the self-hosted address, namespace and queue |
| `temporal-cloud` | A GAIA worker connected to an authorized Cloud namespace | Set the Cloud address, namespace and API key or client certificate |

## Native

Start GAIA with its normal database and worker configuration. A standalone backend can run workflows with SQLite or PostgreSQL and in-memory wakeups. A distributed installation uses PostgreSQL and BullMQ with a scheduling worker. The native engine needs no Temporal service or Temporal credentials. [Background worker configuration](./workers.md)

## Temporal Self-Hosted with Compose {#compose}

The root development Compose file, self-hosted recipe and distributed recipe expose an optional `temporal` profile. Set a random `GAIA_TEMPORAL_DB_PASSWORD` in the Compose environment. Start the two services with the same project and Compose files used for GAIA.

```sh
docker compose --profile temporal up -d temporal-db temporal
```

For the installed self-hosted recipe, run `dc --profile temporal up -d temporal-db temporal` using its existing helper. The Temporal PostgreSQL volume is separate from the GAIA application database. The gRPC frontend binds to loopback on port 7233. The Temporal server creates the `gaia-workflows` namespace by default. Set these variables in GAIA's backend environment and restart its API and scheduling processes.

```dotenv
WORKFLOWS_TEMPORAL_SELF_HOSTED_ENABLED=true
WORKFLOWS_TEMPORAL_ADDRESS=temporal:7233
WORKFLOWS_TEMPORAL_NAMESPACE=gaia-workflows
WORKFLOWS_TEMPORAL_TASK_QUEUE=gaia-workflows-v1
```

For a host-based Yarn backend, use `127.0.0.1:7233`. For an existing Temporal cluster, use its private frontend address and namespace. Configure `WORKFLOWS_TEMPORAL_TLS=true` and a client certificate or API key as required. The Compose auto-setup image is for development and single-host evaluation. Operators running a production Temporal cluster should manage its persistence, schema upgrades, TLS and availability using Temporal's deployment procedures. [Temporal deployment guide](https://docs.temporal.io/self-hosted-guide/deployment)

## Temporal Cloud {#cloud}

Create or select a namespace and grant the GAIA service identity namespace access to start workflows, signal them, inspect history and poll the task queue. Copy the gRPC endpoint and full namespace from your Temporal Cloud console. Configure GAIA with those values and inject the API key through your deployment's secret store.

```dotenv
WORKFLOWS_TEMPORAL_CLOUD_ENABLED=true
WORKFLOWS_TEMPORAL_CLOUD_ADDRESS=<gRPC endpoint with port>
WORKFLOWS_TEMPORAL_CLOUD_NAMESPACE=<full namespace>
WORKFLOWS_TEMPORAL_CLOUD_TASK_QUEUE=gaia-workflows-v1
# Supply WORKFLOWS_TEMPORAL_CLOUD_API_KEY through your secret store.
```

For mTLS authentication, mount the client identity and set `WORKFLOWS_TEMPORAL_CLOUD_CERT_FILE` and `WORKFLOWS_TEMPORAL_CLOUD_KEY_FILE`. Cloud connections use TLS. Keep a GAIA worker polling the configured queue to execute the steps.

## Kubernetes and Helm

For a standalone GAIA pod using a persistent SQLite volume, set `replicaCount: 1` and `deploymentStrategy.type: Recreate`. During an upgrade, Kubernetes stops the old scheduling process before the replacement mounts the database. Workflow state survives the brief API interruption. Distributed deployments use PostgreSQL and can roll their replicas independently.

When switching an existing Helm 4 release from the Kubernetes default rolling strategy to `Recreate`, pass `--server-side=false` on that upgrade so Helm clears the previous rolling-update settings. A fresh installation can select `Recreate` directly.

For self-hosting on Kubernetes, install a private Temporal service and its database separately from the GAIA chart. Supply its frontend Service DNS name. Cloud deployments supply the namespace endpoint. The chart includes both connection profiles on API and worker pods. For example:

Standalone GAIA and scheduling workers open the Temporal connection. A distributed API or runs worker admits executions into the database with the same profile ID, address, namespace and task queue. The chart supplies those settings to all application processes and resolves the Temporal API-key Secret only in the standalone process and workers assigned the `scheduler` role. For mTLS, mount certificate and key files on those same processes.

```yaml
workflows:
  defaultProfile: native
  temporalSelfHosted:
    enabled: true
    address: temporal-frontend.temporal.svc.cluster.local:7233
    namespace: gaia-workflows
  temporalCloud:
    enabled: true
    address: YOUR-NAMESPACE.tmprl.cloud:7233
    namespace: YOUR-NAMESPACE
    apiKeySecret:
      name: gaia-temporal
      key: api-key
```

With standalone memory queues, the combined GAIA container runs workflows. With the chart’s standalone BullMQ profile, a worker container in the same pod handles scheduling. Both receive the Temporal endpoint and namespace. The chart injects the profile's API key Secret into the scheduling container. The chart keeps one such pod during upgrades with the Recreate strategy.

Provide the endpoint from the Temporal Cloud console. Create the named Secret through your deployment secret manager. For standalone containers or App Service, use the same environment variables as Compose and keep the GAIA process running to service waits and timers. In distributed mode, include the scheduling role on a worker with network access to the namespace. API and worker configurations must agree on profile identities. Give GAIA installations with separate application databases distinct Temporal namespaces or task queues. Each worker polling a queue needs access to the same execution receipts.

If Temporal history repeatedly shows `Awaiting the admitted workflow start receipt`, check which worker identities are polling that task queue. A brief retry can occur while GAIA records the start. Repeated retries across workers can indicate that separate GAIA databases share the same queue. Give each installation a dedicated namespace or task queue. When moving an installation, drain its existing executions on their original queue before retiring its poller.

If the Temporal UI shows **Workflow Task Timed Out** followed by **No workers polling**, check the execution status and its exact namespace and task queue. A running execution can be waiting for a worker to process its next task even after GAIA has recorded the terminal result. Restore a compatible GAIA worker on that same queue with access to the original GAIA database. Before retiring a test queue or a worker build, confirm the affected Temporal executions have reached their expected terminal status. Keep their histories for diagnosis.

## Recover a Temporal execution

GAIA records the Temporal run identity for each admitted execution. If an operator resets or terminates that run outside GAIA, the reconciler can place the affected execution on hold and invalidate its worker lease. Its history records the reason under `execution.runtime_attention`. Each admitted child workflow has its own Temporal history and can finish independently. Inspect the child executions before deciding whether to cancel outstanding work.

During an installation restore, suspend workflow writes before starting GAIA. Preserve the bundled Temporal database alongside GAIA’s SQL backup, or compare GAIA’s restored history with the history retained by your external Temporal service. Follow the [self-hosted restore procedure](./self-hosted-backup.md#restore-on-a-fresh-host) before releasing the hold.

When GAIA prunes a completed Temporal execution, it retains a small receipt with the terminal status, step identity and result hash. A delayed worker can retrieve that receipt after GAIA removes the input and output. Older executions pruned before receipt storage was available may lack the original hash. Use the retained Temporal history and destination evidence to investigate those executions.

## Verify a deployment

From the framework checkout, set `GAIA_WORKFLOW_TEST_API` to the target URL ending in `/api/v1/`. Set `GAIA_WORKFLOW_TEST_ORIGIN` to the permitted web origin and supply a disposable owner's email and password using `GAIA_WORKFLOW_TEST_EMAIL` and `GAIA_WORKFLOW_TEST_PASSWORD`.

```sh
node --import tsx packages/backend-core/test/acceptance/workflows/http.acceptance.ts
```

The check expects all three profiles by default. For a native-only deployment, set `GAIA_WORKFLOW_TEST_PROFILES=native`. The check publishes a decision workflow, runs the same version on each selected profile, approves each waiting execution, and verifies its output, history and idempotent start. It leaves the executions available for inspection.

To test larger graphs, use the same isolated deployment and owner. From `packages/backend-core`, run `node --import tsx test/acceptance/workflows/branching.acceptance.ts`. The runner publishes reusable grant-review, shipment and regional-dispatch workflows. On each selected runtime it checks eleven cases, including a human approval, cancellation of a losing child and three distinct paths through a 256-node graph. You can open those definitions under **Workflows** in any client signed in as the test owner.

To verify the exact tool approval path on a local QA API, enable the registered `approval_required_calculator` function. Set `GAIA_WORKFLOW_TOOL_APPROVAL_ACCEPTANCE=1` and list the desired runtime profiles in `GAIA_WORKFLOW_TEST_PROFILES`, separated by commas. The test reviews the arguments, exercises a stale approval and repeats both the approve and reject decisions.

```sh
node --import tsx packages/backend-core/test/acceptance/workflows/tool-approval.acceptance.ts
```

The chat acceptance test starts a disposable local backend and a deterministic provider. It sends user messages through the GAIA Runs API, reviews the publication approval, and runs a registered inventory lookup. Build `packages/backend-core` first, set `GAIA_WORKFLOW_AGENT_ACCEPTANCE=1`, then run this command from that package directory.

```sh
node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config test/acceptance/workflows/agent-authoring.acceptance.ts
```

Read [the official Temporal chart](https://github.com/temporalio/helm-charts), [GAIA worker roles](./workers.md) and [workflow recovery](../core-concepts/workflows.md).

When OpenTelemetry is enabled, scheduling workers report `workflow_runtime_available` for each profile. They also sample active execution counts and the oldest update age by profile and status every minute (`workflow_active_count`, `workflow_oldest_state_age_ms`). A nonzero `workflow_trigger_gap_count` means retained evidence no longer covers at least one active generation's cursor. Inspect the affected bindings before reactivation. These metrics use aggregate dimensions and exclude owner and workflow IDs.

## Rolling a Temporal workflow build

A Temporal execution records its deployment identity when GAIA admits it. GAIA derives this identity from the address, namespace and task queue. Credentials can rotate at the same address. An operator can run overlapping worker builds against one namespace. Set the following per profile on the API and scheduling workers.

| Setting | Self-hosted environment variable | Cloud environment variable |
| --- | --- | --- |
| Build for new admissions | `WORKFLOWS_TEMPORAL_ADMISSION_BUILD` | `WORKFLOWS_TEMPORAL_CLOUD_ADMISSION_BUILD` |
| Build polled by this worker | `WORKFLOWS_TEMPORAL_WORKER_BUILD` | `WORKFLOWS_TEMPORAL_CLOUD_WORKER_BUILD` |
| Pause new starts and binding activation | `WORKFLOWS_TEMPORAL_DRAINING` | `WORKFLOWS_TEMPORAL_CLOUD_DRAINING` |

1. Start candidate workers with their `WORKER_BUILD` set to the new build ID. GAIA uses the configured base task queue plus `--<build>`. An empty admission build or the value `legacy` selects the original unsuffixed queue. A worker with no explicit build follows its configured admission build.
2. Replay retained representative histories against the candidate bundle. Include a workflow with a pending decision and a workflow completed by the previous build.
3. Set `ADMISSION_BUILD` on the API and scheduling workers while keeping the old workers on their explicit `WORKER_BUILD`. New manual and triggered starts use the new queue. Existing executions and their children retain their original deployment.
4. Keep the old workers online until old executions finish and detached remote cancellations clear. A profile-wide drain rejects new starts with HTTP 503 and `workflow_profile_draining`. Durable triggers keep their cursors and retry. Existing workflows continue processing decisions and cancellations. Leave the profile enabled while draining it.

## Recovering an external effect

An uncertain write parks the execution. Look up the destination's receipt using the operation ID and exact arguments shown in the step history. Record a verified completion or failure with evidence. An intentional repeat takes a new occurrence ID, operation ID and exact approval. Its history links to the original occurrence. Use a linked rerun when an entirely new execution of the retained original input and version is appropriate.

Restore GAIA and self-hosted Temporal from coordinated backups while external writes are suspended. Keep the independent destination receipt available. GAIA can reconstruct a terminal projection when the retained pure output and the verified service digest agree. Missing evidence leaves the execution on hold. Owner and project deletion detach a minimal remote cancellation record that the scheduling worker processes against its pinned deployment.

## Runtime signals

GAIA emits `gaia.workflow.admit` and `gaia.workflow.step` spans. The step span links to the durable admission and carries the execution, occurrence and operation IDs. Aggregate metrics include `workflow_admission_to_start_ms`, `workflow_completion_ms`, `workflow_oldest_due_ms`, `workflow_oldest_approval_ms`, `workflow_projection_lag_ms`, `workflow_expired_leases`, `workflow_duplicate_admissions`, `workflow_stale_settlements` and `workflow_ambiguous_outcomes`. Payloads and owner IDs are excluded from metric labels.

The scheduled canary starts a pinned workflow on the requested profile and expects the exact random `input.marker` back. Publish a dedicated workflow containing one output node with `value: { "from": "input", "path": ["marker"] }`. Set `GAIA_WORKFLOW_CANARY_API` to the versioned API base URL, `GAIA_WORKFLOW_CANARY_ORIGIN` to the allowed web origin, and `GAIA_WORKFLOW_CANARY_EMAIL` and `GAIA_WORKFLOW_CANARY_PASSWORD` from the canary owner's secret. Set `GAIA_WORKFLOW_CANARY_WORKFLOW_ID`, `GAIA_WORKFLOW_CANARY_PROFILE` and an optional `GAIA_WORKFLOW_CANARY_VERSION` (default 1). The command exits unsuccessfully after two minutes if GAIA does not return the expected marker.

### Scheduling the Kubernetes canary

Create the dedicated canary owner and publish its single-output version. Store its email, password and workflow ID in the API namespace under the keys `email`, `password`, and `workflow-id`. The chart uses that Secret only in the canary pods. Set an allowed browser origin. The API base defaults to the chart's internal Service.

```yaml
workflows:
  canary:
    enabled: true
    schedule: "*/15 * * * *"
    profiles: [native, temporal-self-hosted, temporal-cloud]
    existingSecret: gaia-workflow-canary
    origin: https://gaia.example.com
    version: 1
```

List only enabled runtime profiles. Each profile gets its own CronJob with overlapping probes disabled. Inspect the Job exit status and its execution ID when a probe fails. The backend npm package exposes the `gaia-workflow-canary` command. The Docker image includes `/app/workflows/canary.mjs` for external job schedulers.

For a versioned Temporal rollout, set `admissionBuild`, `workerBuild` and `draining` under the appropriate `workflows.temporalSelfHosted` or `workflows.temporalCloud` Helm block. Operator-managed Kubernetes and AKS can use the optional [Temporal PostgreSQL overlay in gaia-infrastructure](https://github.com/gaia-framework/gaia-infrastructure/tree/develop/gitops/examples/workflows). GAIA's scheduling workers poll the configured profile. Native execution uses the same scheduling deployment.
