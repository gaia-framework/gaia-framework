# GAIA Backend Deployment Examples

For the complete sequence, start with the
[Kubernetes installation guide](../../../docs/docs/deployment/kubernetes.md) and
[chart README](../README.md). These files are templates to copy into your deployment
repository; replace placeholders before installing.

These examples keep portable framework defaults, deployment configuration, and
credentials separate:

```text
chart defaults              portable behavior
runtime-config.yaml         non-secret deployment YAML
values-*.yaml               workload and image configuration
gaia-backend-common Secret  shared provider and persistence credentials
auth component Secrets      issuer or verifier authority by process role
```

Replace every `REPLACE_*` value and the non-pullable all-zero example digest
before deploying. Never commit a rendered Secret, `.env` file, provider
credential, private key, or installation token.

## Prerequisites

From the matching source checkout, restore the locked chart dependencies first:

```sh
helm repo add bitnami https://charts.bitnami.com/bitnami
helm dependency build charts/gaia-backend
helm lint charts/gaia-backend
```

Use `dependency build` for installation and `dependency update` when updating the
chart's dependencies.

Standalone requires Kubernetes, Helm, exactly one backend replica, disabled
autoscaling, and a writable data volume when SQLite persistence is required.
Distributed mode additionally
requires PostgreSQL, Redis, BullMQ configuration, shared object storage, and a
completed migration Job. Provision those dependencies before GAIA.

For standalone with Redis and BullMQ, add [values-standalone-bullmq.yaml](values-standalone-bullmq.yaml) to your deployment values and supply the database and Redis credentials. The pod runs the API and combined worker together. Standalone with memory queues runs the scheduler inside the API. [Watcher deployment and verification](../../../docs/docs/deployment/kubernetes.md#watchers-and-queue-selection)

Use an immutable image digest, a full 40-character Git commit image tag, or an
immutable GitVersion semantic tag such as `18.1.0`, `18.1.0-alpha.42`, or
`18.1.0-beta.3`. Distributed chart validation rejects mutable channel aliases
such as `latest`, `alpha`, and `beta`, abbreviated commit tags, and malformed
versions. Production dependencies should use immutable image digests as well.

## Separate React frontend

[frontend.yaml](frontend.yaml) defines a separate Deployment and Service for the
React app. Replace its image and hostnames and configure HTTPS routing using the
[installation guide](../../../docs/docs/deployment/kubernetes.md#6-connect-the-react-frontend-and-clients).

## Secret Contract

Create `gaia-backend-env` outside Git. An authenticated deployment normally
provides these core keys:

```text
JWT_ISSUER
AUTH_ACCESS_TOKEN_ACTIVE_KID
AUTH_ACCESS_TOKEN_PRIVATE_KEY_PEM_BASE64
AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON
AUTH_REFRESH_TOKEN_HMAC_KEY
AUTH_CSRF_HMAC_KEY
PASSWORD_RESET_TOKEN_HMAC_KEY
EMAIL_CONFIRMATION_TOKEN_HMAC_KEY
IDENTITY_LINK_TOKEN_HMAC_KEY
```

Generate the access-token key set and dedicated refresh/CSRF HMAC values offline:

```bash
yarn workspace @gaia-framework/backend auth:keys generate --output-dir ./private/auth-keys
```

The protected `auth-runtime-secrets.json` file contains values ready for secret-manager import.
It must never be committed or mounted as a ConfigMap. The public
`access-token-jwks.json` is an offline reference artifact. GAIA derives and serves the runtime
`/.well-known/jwks.json` response from `AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON`; do not deploy a
separate web server or ConfigMap for the generated file.

For signing-key rotation, first deploy a key ring containing both old and new public keys. Then switch
the active `kid` and private key on API issuers, wait one access-token lifetime plus clock tolerance,
and only then remove the old public key. Workers need verification keys, not the private key. Keep the
refresh and CSRF HMAC keys stable unless an intentional global session invalidation is planned.

Initial owner bootstrap may additionally use:

```text
INITIAL_OWNER_EMAIL
INITIAL_OWNER_PASSWORD
GAIA_AUTH_EMAIL_ENABLED=true
```

These are one-time inputs. Remove both keys from the Secret after the first successful API startup;
the durable `owner_bootstrap` marker remains sealed. Workers do not consume bootstrap authority.
Email authentication must remain enabled until the owner has another enabled primary sign-in
method.
See the framework Initial Owner Bootstrap deployment guide for recovery and multi-replica rules.

Email/password authentication and SMTP delivery are separate controls. An SSO-first deployment may
set `GAIA_AUTH_EMAIL_ENABLED=false` while keeping `EMAIL_ENABLED=true` and SMTP credentials in the
Secret so confirmation, recovery, and canonical-email changes remain available. With both controls
disabled, GAIA runs in supported degraded mode: SSO/passkey sessions work, while delivery-dependent
capabilities are disabled and their APIs fail before creating pending tokens. Never put SMTP
credentials in the runtime ConfigMap.

Google sign-in is optional and uses a public Google Web OAuth client ID, not a client secret. Put
the following non-secret values in the runtime ConfigMap when it is enabled:

```yaml
auth:
  providers:
    google:
      enabled: true
      clientId: 123456789-example.apps.googleusercontent.com
      allowedHostedDomains: []
      challengeTtlMinutes: 5
```

Authorize the exact external frontend origins in Google Cloud. Do not add callback redirect URIs
for the GIS JavaScript callback flow, and do not copy the Google-generated client secret into a
Kubernetes Secret. See the Google Sign-In deployment guide for branding, CSP, and account-linking
requirements.

Standalone filesystem media storage also requires a stable
`BLOB_STORAGE_DELIVERY_SIGNING_KEY` in the Secret. Generate it with a
cryptographically secure secret generator and provide at least 32 characters.
Rotating it invalidates outstanding
media URLs, but stored objects remain intact and new URLs are generated
automatically.

Distributed mode requires the connection keys selected by the canonical
distributed profile:

```text
POSTGRES_DATABASE_URL
POSTGRES_USER
POSTGRES_PASSWORD
POSTGRES_DATABASE_NAME
REDIS_URL
AZURE_STORAGE_MODE
AZURE_STORAGE_CONNECTION_STRING
# Or AZURE_STORAGE_ACCOUNT_NAME plus AZURE_STORAGE_ACCOUNT_KEY
```

Set `POSTGRES_DATABASE_URL` to the PostgreSQL hostname. User, password, database and
`POSTGRES_PORT` (default 5432) are configured separately. `REDIS_URL` takes a full
Redis connection URI. For database TLS, set `POSTGRES_DATABASE_SSL_ENABLED=true`
and configure the trusted CA when your database requires one.

Add provider and integration credentials only for features enabled by the
runtime ConfigMap. Integrations that persist OAuth tokens also require
`INTEGRATION_OAUTH_TOKEN_ENCRYPTION_KEY`.

For a local standalone smoke, create one private env file and import it without committing the
file. A standalone combined process both issues and verifies tokens, so one Secret is appropriate:

```bash
kubectl create namespace gaia --dry-run=client -o yaml | kubectl apply -f -
kubectl -n gaia create secret generic gaia-backend-env \
  --from-env-file=.env.kubernetes \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -f charts/gaia-backend/examples/runtime-config.yaml
```

For distributed deployments, configure layered Secret references:

```yaml
envSecretName: gaia-backend-common
componentEnvSecretNames:
  api: gaia-backend-auth-issuer
  worker: gaia-backend-auth-verifier
  maintenance: gaia-backend-auth-verifier
  migration: gaia-backend-auth-verifier
```

`gaia-backend-auth-issuer` receives the active private key, complete public ring, and refresh/CSRF
HMAC keys. `gaia-backend-auth-verifier` receives only `JWT_ISSUER` and
`AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON`. The dedicated maintenance worker uses that same verifier Secret. Its Azure allocator credentials come from its dedicated service account or private certificate mount. The migration process uses verifier authority because it does
not mint sessions. Existing releases may keep one `envSecretName`, but that grants every pod every
value in that Secret and is not the recommended production boundary.

For production, use External Secrets Operator or Secrets Store CSI with
workload identity. `external-secrets-auth.yaml` shows the issuer/verifier split using remote secret
references and contains no secret values. Create and verify the resulting Kubernetes Secrets before
syncing the GAIA Application. The ConfigMap is safe for non-secret settings only.

Installations that enable durable Runs for Computers or Anthropic approval continuations must also place
`TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY` in `gaia-backend-env` (or the configured
external secret). Use one stable 64-character hexadecimal value across API and worker Deployments.
Keep it available across restarts and rollouts. Finish pending encrypted continuations before rotating it.

## Standalone

The standalone example preserves the framework's single-process behavior and
uses SQLite with pod-local storage for a smoke deployment:

```bash
helm upgrade --install gaia-backend charts/gaia-backend \
  --namespace gaia --create-namespace \
  --values charts/gaia-backend/examples/values-standalone.yaml \
  --wait --timeout 10m
```

Replace `emptyDir` with a PersistentVolumeClaim before relying on data across
pod replacement. Redis, BullMQ, and external PostgreSQL are not required in
standalone mode.

To run durable media with standalone filesystem storage, add the signing key to
`gaia-backend-env`, then apply the PVC and filesystem overlay:

```bash
kubectl apply -f charts/gaia-backend/examples/filesystem-pvc.yaml
helm upgrade --install gaia-backend charts/gaia-backend \
  --namespace gaia --create-namespace \
  --values charts/gaia-backend/examples/values-standalone.yaml \
  --values charts/gaia-backend/examples/values-standalone-filesystem.yaml \
  --wait --timeout 10m
```

The PVC owns both SQLite and `<root>/blobs`. Filesystem storage is rejected in
distributed mode because pod-local storage cannot provide cross-worker
authority. Use Azure Blob Storage for distributed deployments.

## Distributed

Apply the canonical distributed profile first and the environment example
second:

```bash
helm upgrade --install gaia-backend charts/gaia-backend \
  --namespace gaia --create-namespace \
  --values charts/gaia-backend/values-distributed.yaml \
  --values charts/gaia-backend/examples/values-distributed.yaml \
  --wait --timeout 15m
```

The migration Job must complete before API and worker readiness. Keep databases,
Redis, and object storage in separate releases or Argo Applications when their
lifecycle is independent from GAIA.
When the Job is enabled, it is the only process that applies migrations; API and
worker pods validate the schema before becoming ready. Without the Job, the
single standalone pod retains automatic startup migrations.

### Realtime-media staging

The backend chart configures GAIA; it does not embed LiveKit or storage. Layer one of the staging
examples after the normal standalone or distributed values:

```bash
# Preferred managed production staging
--values charts/gaia-backend/examples/values-realtime-media-azure.yaml

# Independently operated external SeaweedFS S3 staging
--values charts/gaia-backend/examples/values-realtime-media-seaweedfs.yaml
```

Create `gaia-realtime-media-provider` and `gaia-realtime-media-staging` with your secret manager or
CSI/External Secrets integration. The Seaweed example additionally expects
`gaia-realtime-media-staging-ca` with key `ca.crt`. Never put provider or storage credentials in a
values file. Every API and worker replica plus every Egress replica must use the same private
bucket/container.

Azure realtime-media staging uses the public Azure Blob endpoint; custom endpoints such as Azurite
are rejected because LiveKit's native Azure uploader cannot forward one. For self-hosted SeaweedFS,
use a replicated operator-managed deployment in production. The local `weed mini` topology is only
an acceptance fixture.

## Argo CD

Edit the repository URLs, exact Git SHA, and image digest in the examples.
Apply the ConfigMap and externally managed Secrets first, wait for them to exist, then apply the
Application:

```bash
kubectl apply -f charts/gaia-backend/examples/runtime-config.yaml
kubectl -n gaia get secret gaia-backend-common gaia-backend-auth-issuer gaia-backend-auth-verifier
kubectl apply -f charts/gaia-backend/examples/argocd-application.yaml
argocd app sync gaia-backend
argocd app wait gaia-backend --health --sync --timeout 900
```

The sample Application deliberately does not own the Secret or ConfigMap. A
production operations repository can add them as another Argo source while
keeping Secret values in External Secrets or CSI.

## Exposure And Verification

Port-forward for a local check:

```bash
kubectl -n gaia port-forward service/gaia-backend 3001:3001
curl --fail http://127.0.0.1:3001/health/live
curl --fail http://127.0.0.1:3001/health/ready
```

For production, prefer Gateway API with a managed Gateway implementation.
Enable `httpRoute` and provide the parent Gateway, hostnames, TLS certificate,
and policy resources owned by your platform. The chart retains Ingress support
for clusters that have not adopted Gateway API.

## Rollback And Teardown

The authorization-session migration is a coordinated client cutover. Before a pre-release database
reset, stop every API and worker, deploy the reviewed migration image, configure the ES256 key ring and
HMAC keys, migrate, and deploy all first-party clients together. Old clients that call `/auth/token`
or expect JWT refresh tokens cannot authenticate after this cutover and must be upgraded; do not add a
password or API-key compatibility grant.

Roll back the chart revision and image digest together:

```bash
helm history gaia-backend --namespace gaia
helm rollback gaia-backend <REVISION> --namespace gaia --wait
```

Remove the example release without deleting externally managed data:

```bash
helm uninstall gaia-backend --namespace gaia
kubectl delete -f charts/gaia-backend/examples/runtime-config.yaml --ignore-not-found
```

Back up PostgreSQL and object storage before destructive teardown. See the
framework Argo CD and multi-instance guides for migration ordering, draining,
provider configuration, secret rotation, and recovery.
