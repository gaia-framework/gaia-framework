# GAIA backend Helm chart

Follow the [Kubernetes installation guide](../../docs/docs/deployment/kubernetes.md)
for a complete setup, including authentication, persistent storage and HTTPS.

To execute remote MCP tools through a private gateway, layer the [MCP gateway values](../../docs/docs/deployment/mcp-gateway.md#kubernetes-and-helm) over your deployment values. The default chart has no gateway dependency.

This chart deploys the GAIA backend in one of two modes:

- **Standalone:** one pod runs the API and workers.
- **Distributed:** separate API and worker Deployments, with optional autoscaling,
  PodDisruptionBudget and a database migration Job.

For Activity and delegated goals, layer [values-delegation.yaml](examples/values-delegation.yaml) after your existing values to allow private preparation with writes suspended. The chart supplies the same settings to the API and workers. Leave `delegation` empty to use existing backend configuration. [Deployment and recovery](../../docs/docs/deployment/delegation.md)

Native workflows use GAIA’s SQL store and scheduler by default. To enable Temporal Cloud or an existing self-hosted Temporal namespace, configure the corresponding profile under `workflows`. To run a self-hosted service on Kubernetes, install Temporal’s chart as a separate release. The optional `workflows.canary` CronJob can exercise one published workflow per enabled profile. [Workflow deployment guide](../../docs/docs/deployment/workflows.md)

For a custom backend image, the API uses the image's startup command. Configure
`workers.combined` to start your app's worker and serve its health probes.
The migration and storage preparation Jobs inherit the image working directory
and run `gaia-backend migrate` and `gaia-backend prepare-local-object-storage`.
Install a compatible `@gaia-framework/backend-core` and put its executable on
the runtime `PATH`. Verify with `gaia-backend --help` inside the image. For
older images or custom initialization, set `workingDir`, `command` and `args`
under the corresponding Job. See [custom backend images](../../docs/docs/deployment/kubernetes.md#using-a-custom-backend-image).

[values-worker-groups.yaml](values-worker-groups.yaml) is an optional example that isolates embedding indexing. Copy its `workers.groups` block into your own distributed values file, or pass the example with `-f` after the distributed profile. An empty `workers.groups` keeps one combined worker Deployment in distributed mode. See [Background workers](../../docs/docs/deployment/workers.md) for role coverage and readiness.

Standalone Pods apply pending migrations at startup. The distributed profile enables
the migration Job before install and upgrade, then Pods validate the schema.
Set `migrations.job.enabled: false` to use automatic startup migration in that profile.
Custom backends can [register their migration directory and history table](../../docs/docs/core-concepts/database.md#application-owned-tables)
in application config. The chart uses the same registration for the Job and Pods.

For a standalone API with a persistent SQLite volume, set `replicaCount: 1` and
`deploymentStrategy.type: Recreate` so upgrades run a single scheduling process.

The optional voice-media subchart deploys GAIA media workers. Install the cluster,
React frontend, Gateway/Ingress controller, Redis and LiveKit separately.
PostgreSQL is an optional dependency, disabled by default; the distributed examples
use an external database.

The bundled dependency now uses PostgreSQL 18. Existing releases that enabled
PostgreSQL 16 must migrate their database before upgrading this chart. Helm does
not migrate PostgreSQL data files. Follow the
[PostgreSQL upgrade guide](../../docs/docs/deployment/postgresql.md); the default
external-database configuration does not upgrade your managed server.

## Prepare and install

From a checkout of the release you intend to deploy:

```sh
helm repo add bitnami https://charts.bitnami.com/bitnami
helm dependency build charts/gaia-backend
helm lint charts/gaia-backend
```

`Chart.lock` selects dependency versions. Use `dependency build` for installation;
`dependency update` is for intentionally changing the locked dependency selection.
Even disabled dependencies must be available when loading the source chart.

When upgrading with `--reuse-values`, Helm retains the previous drain marker path. Set `drain.filePath` to `/app/apps/backend/tmp/.gaia-draining` to use the application-owned directory in the backend image. Deployments using a read-only root filesystem must supply a writable, pod-local mount for their chosen path. The combined worker continues handling maintenance until you enable a dedicated worker. If reused values omit `workers.maintenance.resources`, the dedicated worker inherits `workers.combined.resources`.

Prepare the namespace, runtime ConfigMap, Secrets, persistent storage and a values
file using the installation guide before running:

```sh
helm upgrade --install gaia-backend charts/gaia-backend \
  --namespace gaia --create-namespace \
  --values charts/gaia-backend/examples/values-standalone.yaml \
  --values charts/gaia-backend/examples/values-standalone-filesystem.yaml \
  --values /path/to/your/deployment/values.yaml \
  --wait --timeout 10m
```

The example image repository and all-zero digest are placeholders. Replace them
with your image repository and tag or digest. For distributed mode, use an immutable
digest, full 40-character Git commit tag or immutable semantic release tag. The
source chart's `appVersion` is development metadata; chart/image releases are described
in [release versioning](../../docs/docs/deployment/versioning.md).

## Configuration reference

| Values | Purpose |
| --- | --- |
| `image`, `imagePullSecrets` | Backend image and namespace-local registry credentials. |
| `envSecretName`, `componentEnvSecretNames` | Shared credentials, API signing keys and worker verification keys. |
| `workers.maintenance` | Optional dedicated maintenance Deployment with its own service account, pod labels and credential mounts. See the [hosted Computer identity example](examples/values-hosted-computer-identity.yaml). |
| `workspacePoolController.enabled` | Projects the rotating Kubernetes API credential into the API and worker processes that manage an in-cluster workspace pool. Bind their named service accounts to the execution namespace. Defaults to `false`. See [workspace pool deployment](../../docs/docs/deployment/kubernetes-workspaces.md). |
| `runtimeConfig` | Mount your non-secret backend configuration. |
| `volumes`, `volumeMounts`, `podSecurityContext` | Writable persistent data and storage permissions. |
| `distributed.enabled`, `workers.combined`, `autoscaling` | Configure standalone or distributed operation. For a standalone API with Redis and BullMQ, use the [same-pod worker example](examples/values-standalone-bullmq.yaml). |
| `migrations.job`, `objectStoragePreparation.job` | Optional pre-install/pre-upgrade preparation hooks. |
| `httpRoute`, `ingress` | Backend routes through an existing Gateway or Ingress controller. |
| `voice`, `voiceMedia` | Optional supervised or externally hosted voice media. |

With `autoscaling.enabled=true`, the HPA controls API replicas across upgrades. Set worker replica counts in Helm values. See [replica ownership](../../docs/docs/deployment/kubernetes.md#who-controls-the-replica-count) for fixed sizing, manual scaling and switching to HPA.

See [values.yaml](values.yaml) for all defaults and
[values-distributed.yaml](values-distributed.yaml) for distributed defaults.
Later values files override earlier ones. Arrays such as `extraEnv` and `volumes`
replace the earlier array in full, so include all required entries.

## Related documentation

- [Portable examples and Secret contract](examples/README.md)
- [Multi-instance topology, migrations and recovery](../../docs/docs/deployment/multi-instance.md)
- [Deploy with Argo CD](../../docs/docs/deployment/argocd.md)
- [Authentication setup](../../docs/docs/deployment/authentication-setup.md)
- [Voice-media workers](../gaia-voice-media/README.md)

The backend defaults to port 3001 with `/health/live` and `/health/ready` probes.
After deployment, verify login, storage, queues and any enabled providers on the
target cluster. See the installation guide for checks and persistent standalone
restart/upgrade instructions.
