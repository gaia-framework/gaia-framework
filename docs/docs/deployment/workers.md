---
title: Background workers
---

# Run GAIA background workers

A stock or extended application can start with one backend. The standalone profile hosts background work according to the application configuration. The example app and single-host Compose installation use this layout. Features explicitly configured for a dedicated host need a separate worker process.

## Choose a Kubernetes layout

| Layout | Use it when | Startup |
| --- | --- | --- |
| Standalone | One backend can handle the traffic and background work. | Start the application normally. |
| Distributed, one worker Deployment | The API and background work need independent capacity. | Apply the distributed Helm profile. All worker replicas run the combined worker entrypoint. |
| Distributed, grouped workers | A particular workload needs independent CPU, memory or replicas. | Give that role its own group and put the remaining roles together. Each Deployment runs the same application image and worker entrypoint. |
| Distributed, one Deployment per role | Each enabled role needs an independent resource budget or rollout. | Use the same group settings with one active role per group. Assign disabled roles alongside an active role to keep the release ready. |

For a custom image, compile a small worker entrypoint that calls `startCombinedWorkers(createBackendOptions())` with the same application registrations as the API. Set the chart's worker working directory and command to start that compiled file. Applications using the framework's named worker entrypoints or the stock Yarn scripts can continue to use them directly. Only the combined worker entrypoint reads `GAIA_WORKER_ROLES`.

## Run workers from source

After building the stock backend, run these commands from `apps/backend`. From the repository root, prefix the script name with `yarn workspace @gaia-framework/backend`.

| Command | What runs |
| --- | --- |
| `yarn start` | The application backend. Standalone mode handles work configured for inline processing. The [self-hosted Compose setup](./self-hosted.md) uses this mode. |
| `yarn workers` | One combined worker process. With no role selection, it tries every role in the inventory below and starts the ones enabled by configuration. |
| `yarn worker:<name>` | One dedicated process. Stock names are `runs`, `scheduler`, `webhooks`, `maintenance`, `embedding-indexing`, `memory-indexing`, `conversation-recall-indexing`, `code-review`, `connected-device-mqtt` and `voice-media`. |
| `yarn workers:dev` | A local development launcher with prefixed logs. It starts the first nine named commands above in separate processes. |

Use the development launcher to debug individual processes. Their database and queue settings must agree. Migrate the shared database first. For the full nine-process setup:

- Use PostgreSQL with pgvector, set `REDIS_ENABLED=true`, point `REDIS_URL` at Redis and set `QUEUE_PROVIDER=bullmq` for Runs, scheduling and webhook delivery.
- Enable the indexing features you want. Set `MAINTENANCE_HOST_MODE`, `EMBEDDING_INDEXING_HOST_MODE`, `MEMORY_INDEXING_HOST_MODE` and `CONVERSATION_RECALL_INDEXING_HOST_MODE` to `dedicated-worker` for their respective processes. The memory-indexing host also needs a configured, available semantic embedding model.
- For code review, complete the [GitHub App and pinned workflow setup](../using-gaia/code-review-github-app-setup.mdx), configure its review model, enable `CODE_REVIEW_ENABLED` and set `CODE_REVIEW_WORKER_HOST_MODE=dedicated-worker`. To exercise MQTT, configure a broker, gateway credentials and provisioning according to the [MQTT guide](../using-gaia/mqtt-connected-devices.mdx).
- Each child applies its own startup checks. A child that exits successfully because its feature is disabled leaves its siblings running. A failed command stops the other children. Use Ctrl+C to stop the launcher.

The combined host also handles user-event delivery, device-event evaluation, device liveness and realtime-media work. The local nine-process launcher includes the MQTT gateway and omits those four roles. Start `worker:voice-media` separately if you need the dedicated voice-media service. For Kubernetes, use the chart's worker Deployments so each Pod has its own readiness and resource settings.

The stock app compiles `apps/backend/src/workers/index.ts` into its own `build/workers/index.js`. An extended app compiles its own entrypoint and passes its own registrations to backend-core. The package provides the worker implementations. Package consumers run the scripts defined by their application. For example, `gaia-example-app` exposes `worker:combined`, `worker:runs`, `worker:connected-device-mqtt` and `worker:voice-media`. Inside the framework repository, the backend-core workspace also has a contributor-only `workers:dev` launcher for its seven named processes (Runs, scheduler, webhooks, maintenance and the three indexing workers).

## Isolate indexing

Use the distributed prerequisites and install command in [Kubernetes installation](./kubernetes.md). The optional `values-worker-groups.yaml` example supplies the group definitions below. You can put them directly in a single values file alongside your distributed settings, or layer the example after `values-distributed.yaml` and before your own overrides. Both the chart and the backend image need worker-group support. Roll out the compatible image using the existing combined worker before enabling groups.

```yaml
workers:
  groups:
    indexing:
      roles: [embedding-indexing]
      replicaCount: 1
      resources:
        requests: {cpu: 100m, memory: 256Mi}
        limits: {cpu: "1", memory: 1Gi}
    general:
      roles: [remaining]
```

The example gives document processing its own resource budget. Set limits using measured CPU and memory for your documents. Each group inherits omitted replica and resource settings from `workers.combined`. An explicit resources map supplies the whole group budget. Replicas of a group share its assigned work using the existing queues, leases and feature configuration. A group selects where a feature can run. Enabling the feature, configuring its dependencies and selecting its dedicated host mode still use application settings.

Assign each role to exactly one group. A single group can use `[remaining]` to cover every other role, including roles added by a future compatible release. To isolate every role, use one group per row below. The chart rejects incomplete assignments, duplicate or unknown roles and group sizes below one. Keep `workers.groups` empty for the original combined worker Deployment.

| Role | Work |
| --- | --- |
| `runs` | Run execution, interrupted Run recovery and subagent dispatch |
| `scheduler` | Scheduled tasks, watcher checks, workflow runs, Insights, [delegated goals and Activity delivery retries](./delegation.md) |
| `user-events` | Durable user-event delivery |
| `webhooks` | Webhook delivery |
| `maintenance` | Enabled maintenance jobs |
| `memory-indexing` | Memory indexing, personal memory consolidation and [Adaptive Identity reflection](../core-concepts/adaptive-identity.md#deployment), each enabled with its own configuration |
| `embedding-indexing` | Embedding projection updates and uploaded Knowledge document processing |
| `conversation-recall-indexing` | Conversation recall indexing |
| `code-review` | Configured code review work |
| `device-events` | Connected-device event evaluation |
| `device-liveness` | Connected-device liveness sweeps |
| `realtime-media` | Realtime media background work |

The MQTT gateway and voice-media worker have their own entrypoints and deployment requirements. Adding groups does not start those services.

## Check a rollout

Use `kubectl get pods -l gaia-worker-group=indexing` in the release namespace. Forward a worker Pod's health port (default `3002`) and request `/health/ready`. Grouped workers report each assigned role as `started` or `disabled` according to its host's startup result. A group with only disabled roles stays live and returns HTTP 503 for readiness. Put disabled roles in a group with active work until you enable them. A startup exception stops the group and closes hosts already started. Dependency failure or drain makes the Pod unready. This probe reports host startup and dependency health. Use queue age, failed jobs and a completed operation to check that work is making progress.

When changing assignments, allow in-flight work to drain and monitor queue depth while Deployments are replaced. For a smoke test, upload a small text document to Knowledge and wait for it to become ready. Start a Run using an app-owned approval tool, replace its worker Pod while approval is pending, approve the original request and check for a single receipt. Use a disposable release for outage tests.

## Planning and assignment recovery

[Assisted planning](../core-concepts/autonomous-planning.md) runs on the existing delegation reconciliation host. Keep mode, planning limits and the shadow flag consistent with the API. No additional model or scheduler process is required. Reconciliation revisits due evidence and records candidate decisions alongside assignment revisions. Follow [Activity recovery](../core-concepts/activity-recovery.md) before reclaiming work with an uncertain external outcome.
