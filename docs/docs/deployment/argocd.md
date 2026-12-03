---
sidebar_position: 4
---

# Argo CD Deployment

For a first installation, follow the [Kubernetes installation guide](./kubernetes.md)
before configuring Argo CD.

GAIA can be deployed through Argo CD using the reusable Helm chart and a
deployment-owned configuration overlay.

Portable ConfigMap, values, Secret-contract, and Application examples are
available in `charts/gaia-backend/examples`. Copy them into an operations
repository and replace every repository, revision, image, hostname, and Secret
placeholder before deployment.

To keep your image digests, hostnames and Argo CD Applications in your own deployment repository, follow the [operator overlay walkthrough](https://github.com/gaia-framework/gaia-infrastructure/blob/HEAD/gitops/operator-overlays.md). It uses an AKS gateway and links to the local Kubernetes recipe.

## Recommended Ownership

```text
GAIA source repository
  portable config.yaml
  Helm chart

operations repository
  Argo Applications
  environment values
  non-secret runtime ConfigMap

secret authority
  External Secrets, Secrets Store CSI, or a pre-created Kubernetes Secret
```

Do not commit API keys, OAuth credentials, private keys, database passwords, or
rendered Secret manifests.

## Runtime Configuration

Create a ConfigMap containing a supported layered filename:

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: gaia-runtime-config
data:
  config.production.local.yaml: |
    defaultModel: openai/example-model
    ai:
      llm:
        providers:
          openai:
            enabled: true
```

Reference it from Helm:

```yaml
runtimeConfig:
  enabled: true
  existingConfigMap: gaia-runtime-config
  key: config.production.local.yaml

envSecretName: gaia-backend-common
componentEnvSecretNames:
  api: gaia-backend-auth-issuer
  worker: gaia-backend-auth-verifier
  migration: gaia-backend-auth-verifier
```

The chart mounts the overlay into API, worker, and migration containers.
Provider credentials referenced by the base configuration are resolved from the
Secret at process startup.

## Argo Application

Use exact Git commits for Git sources and immutable image digests in production.
A multi-source Application can read the chart from the GAIA repository and
values plus runtime configuration from an operations repository. Keep
dependency services in a separate Application when they have an independent
lifecycle.

Provision the configured Azure Blob container before applying the GAIA
Application. API, worker, and migration containers validate cloud storage;
they do not create it. Keep container-administration authority in the
infrastructure Application and grant the GAIA workload only its required object
permissions. Azurite belongs only in local acceptance overlays and must never be
configured as a production fallback.

Enable the migration Job for distributed deployments. Its PreSync hook must
complete before API and worker workloads become ready. API and worker pods
should run with migration mode `validate`.

Set `EMBEDDING_INDEXING_HOST_MODE=dedicated-worker` in the distributed values. The chart's combined
worker Deployment drains generic knowledge generation rebuilds together with the memory and
Conversation-recall hosts. Profile changes are GitOps configuration changes, but activation is
database-authoritative: Argo must not mark a partially built generation active. Check
`embeddings:status` from the exact immutable backend image after rollout and use the offline
rollback command if post-activation validation requires restoration.

## Secrets

For authorization sessions, split secret authority by process role:

| Secret | Consumers | Auth values |
| --- | --- | --- |
| `gaia-backend-auth-issuer` | API pods | issuer, active `kid`, private signing key, public key ring, refresh HMAC, CSRF HMAC |
| `gaia-backend-auth-verifier` | workers and migration Job | issuer and public key ring only |
| `gaia-backend-common` | all roles | database, queue, storage, provider, and integration settings |

The chart layers `componentEnvSecretNames` after the common `envSecretName`. This preserves the
existing single-Secret mode for development while preventing verify-only processes from minting
access tokens or refresh sessions in production. Generate the auth material and follow the complete
[Authentication Setup](./authentication-setup.md) runbook before the first sync.

`charts/gaia-backend/examples/external-secrets-auth.yaml` is a value-free External Secrets Operator
example. Replace its store and remote-key placeholders in the operations repository. Argo CD should
not own literal Secret values. If Secrets are reconciled by a separate Application, make that
Application healthy before syncing GAIA; sync waves order manifests but do not replace checking that
the target Kubernetes Secrets were actually created.

`INITIAL_OWNER_EMAIL` and `INITIAL_OWNER_PASSWORD` are required only for the first unsealed API
startup. After bootstrap completes, remove them from GitOps-managed secret sources and restart the
API workloads; GAIA permanently ignores stale values but warns while they remain configured. Do
not use Argo to reopen a sealed bootstrap. See [Initial Owner Bootstrap](./owner-bootstrap.md).

Offline owner password reset and catastrophic owner recovery are break-glass database operations,
not Argo sync actions. Scale API and worker Deployments to zero, run an ephemeral Job or pod from
the exact immutable backend image with existing configuration and database Secret mounts, provide
the password interactively or through stdin, delete the workload, and restore the Deployments. Do
not commit recovery passwords to GitOps, Helm values, manifests, or temporary Secret resources.

For production, prefer:

1. External Secrets backed by a cloud secret manager; or
2. Secrets Store CSI with workload identity.

A manually created Kubernetes Secret is acceptable for development, but it
must remain outside Argo's Git source. Grant the Argo AppProject an exact orphan
exception only for intentionally externally managed Secret names.

Rotate credentials in the external authority, wait for the Kubernetes Secret
to refresh, and restart API and worker Deployments. Coordinate database
credential rotation with the database itself.

## Providers And Integrations

Configuration selects enabled providers and deployment catalogs; Secrets supply
credentials. Use Kubernetes Service DNS names for in-cluster inference servers.
`host.docker.internal` is a Docker Desktop development address and must not be
used for production clusters.

Configure OAuth and GitHub App callbacks with the externally reachable GAIA URL.
An unavailable optional model provider should remove only that provider's
models; it must not prevent healthy providers from appearing.

## Local Docker Desktop Access

Port-forwarding is appropriate for local acceptance when no Gateway or ingress
controller is installed:

```powershell
kubectl -n argocd port-forward service/argocd-server 8080:443
kubectl -n gaia-distributed-gitops port-forward service/gaia-distributed 3001:3001
```

These are host processes and must be restarted after the host, Docker Desktop,
or the forwarding process restarts. If a host nginx proxy targets
`127.0.0.1:3001`, an absent GAIA port-forward produces `502 Bad Gateway` even
when every Kubernetes workload is healthy. Verify the cluster and local bridge
separately:

```powershell
kubectl get nodes
kubectl -n argocd get applications
kubectl -n gaia-distributed-gitops get deployment
curl.exe -sS http://127.0.0.1:3001/health/ready
```

Production clusters should expose GAIA through a managed load balancer or
Gateway API implementation rather than a workstation port-forward.

## Rollout And Recovery

1. Run migrations against the target database.
2. Roll workers and API pods with readiness and drain handling.
3. Verify `/health/live`, `/health/ready`, object upload/download/delete, model
   discovery, authentication, queue processing, embedding generation coverage, and cross-pod
   event delivery.
4. Roll back the Argo Git revision and image digest together if validation
   fails.

Back up PostgreSQL and shared object storage according to their providers'
procedures. Redis queue persistence and recovery policy should match the
deployment's durability requirements.
