---
sidebar_position: 1
title: Kubernetes Installation
---

# Install GAIA on Kubernetes

Install the GAIA backend with Helm, configure HTTPS and connect the React frontend.
The guide starts with a persistent standalone deployment, then explains distributed
operation.

Commands use Bash and run from the repository root. On Windows, use WSL or Git Bash,
or adapt the commands for PowerShell.

Use the chart at `charts/gaia-backend`. The legacy `infra/helm/gaia-backend`
directory contains only a compatibility pointer. Keep your values files and
non-secret configuration in a deployment repository, and credentials in a secret
manager or a local directory with restricted access.

## 1. Choose the cluster and topology

| Topology | Dependencies and behavior |
| --- | --- |
| Standalone | One combined backend replica, no HPA. SQLite and filesystem media can share a persistent volume. PostgreSQL and Redis are not required. |
| Distributed | Separate API/worker pods, PostgreSQL, Redis/BullMQ, shared Azure Blob Storage, migrations and metrics-server for the supplied HPA profile. |

The distributed profile starts one combined worker Deployment by default. To isolate a busy workload or run one Deployment per role, see [Background workers](./workers.md) for role assignments, resource limits and readiness checks.

The backend chart does not create a cluster, install an ingress controller, deploy
the React/admin frontends or install LiveKit. The optional voice-media dependency
installs GAIA media workers; it is not a LiveKit server. Manage PostgreSQL, Redis
and object storage separately from the GAIA release.

The supplied PostgreSQL configurations target PostgreSQL 18 with pgvector.
Existing databases require a major-version migration before changing their image
or Helm dependency. See [PostgreSQL setup and upgrades](./postgresql.md).

Install Docker when using local containers, `kubectl` compatible with the target
cluster, and Helm. Building images or generating auth keys from source also needs
Node 24 and the repository's Yarn release. Use a release checkout and
matching backend/frontend images; see [versioning](./versioning.md).

### Local cluster

Install [kind](https://kind.sigs.k8s.io/docs/user/quick-start/) and use Docker's Linux
container engine. Choose a new cluster name and a private kubeconfig path:

```sh
kind get clusters
kind create cluster --name gaia-demo \
  --kubeconfig /path/to/private/gaia-demo.kubeconfig --wait 5m
export KUBECONFIG=/path/to/private/gaia-demo.kubeconfig
kubectl config current-context
kubectl get nodes
kubectl get storageclass
```

Use a new cluster name and create the kubeconfig's parent directory before running
these commands. Check the selected context before applying manifests. Use kind for
local development and testing.

### Existing or managed cluster

Obtain a dedicated kubeconfig from the cluster operator, select it through
`KUBECONFIG`, and verify nodes and StorageClasses with the commands above. Provision
networking, DNS, a compatible persistent-volume provisioner and your chosen
Gateway/Ingress controller through the platform's normal installation procedure.
The namespace needs quota for the chart's CPU, memory and ephemeral-storage
requests. Distributed mode also needs working metrics-server if HPA is enabled.

### Use a VM as a Computer

A GAIA backend on k3s or AKS can use a separate Linux VM as a Computer. The cluster runs the APIs and workers. The agent in the VM connects out to GAIA and starts the workspace containers on the guest's Docker engine. Workspace files live on the guest's retained DATA disk. This route requires no Kubernetes permission to create workspace pods or PVCs.

| Computer | What the operator supplies |
| --- | --- |
| Enrolled local or Azure VM | A signed guest bound to its owner, an enabled `provider: docker` execution profile with a `machine` section, and a guest-reachable GAIA endpoint. The operator provisions and powers the VM. |
| Hosted Azure Computer | The same guest connectivity, plus an approved numbered Azure Compute Gallery image, a private execution subnet, storage policy, allocation limits and a maintenance worker with scoped Azure permissions. The control plane may run on-premises if it can reach Azure and the guest can reach it. |

Use the distributed Helm profile with PostgreSQL, Redis routing, private shared artifact storage and the Run and maintenance workers. Mount the deployment-owned profile definitions through `runtimeConfig.existingConfigMap`, enable machine management and durable workspace execution, and configure the same machine authority, audience, image pins and callback URLs on the relevant replicas. Computer-selected Runs require `ai.llm.options.execution.enabled` (`GAIA_DURABLE_RUNS_ENABLED=true` in the packaged configuration). Store a stable, operator-generated 32-byte key as 64 hexadecimal characters in `TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY` and make it available to the API and Run workers. Select a model whose configured provider supports durable execution, such as an Azure deployment using the Responses API. Ordinary chats can keep `durableByDefault` disabled. Enable `tools.capabilities.workspace.enabled` for workspace files and commands. A desktop profile also needs `tools.capabilities.workspace_gui.enabled` for mouse, keyboard and screenshots. Owners choose allowed functions in Settings → Tools. Keep signing secrets in the Secret store. Select a machine profile for the default if the deployment runs all workspaces remotely. Leave the node Docker socket unmounted. [Computer configuration and guest enrollment](./azure/personal-computers.md#prepare-the-control-plane-and-private-route)

**Routes.** Point the guest's WSS management and runner URLs at the GAIA API service through a TLS hostname that the guest can resolve and trust. Route `/workspace-machines/connect`, `/runner`, and the browser's `/session?desktopInput=1` with WebSocket upgrades. Route `/api/v1` to that service for enrollment, artifacts and authenticated desktop video. Stream video and authorization heartbeats without buffering. A dedicated API hostname with a root route covers these paths. On a shared web hostname, forward the backend paths before the frontend's single-page fallback. For Azure Application Gateway for Containers, use Gateway API for WebSockets and configure the desktop streaming route's request timeout. The default 60-second request limit applies even while bytes are flowing. [WebSocket support](https://learn.microsoft.com/en-us/azure/application-gateway/for-containers/websockets) · [Gateway request timeouts](https://learn.microsoft.com/en-us/azure/application-gateway/for-containers/application-gateway-for-containers-components#request-timeouts)

When GAIA’s callback hostname uses private PKI, put the public CA certificate PEM in `workspace-machines.callbackCaPem` in the runtime ConfigMap on the APIs and workers. The machine agent uses its own `caPem` to connect to the management endpoint. The separately isolated workspace runner receives the callback certificate in its signed launch authority. Test both connections by starting a fresh workspace and receiving its first desktop frame. [Machine trust and callback configuration](../architecture/workspace-machine-authority.md)

If pods cannot reach their own public load balancer, configure internal DNS to resolve the same HTTPS hostname to the private ingress address. The browser and guest can still use the public address, and the certificate covers the same name on both routes. The chart also accepts `hostAliases` for a fixed internal address and `dnsConfig` for pod resolver settings. These apply to the API, workers, migration and storage preparation Jobs. Verify a signed artifact download from the browser as well as a storage read from the backend.

For a Gateway API controller that supports request timeouts, the chart accepts `timeouts` per `httpRoute.rules` entry. This example gives workspace requests and desktop connections a 20-minute window on a dedicated backend hostname. Other API requests use the gateway's normal timeout. Choose the window for the longest desktop session your installation supports.

```yaml
httpRoute:
  enabled: true
  parentRefs:
    - name: gaia-gateway
  hostnames:
    - api.example.com
  rules:
    - matches:
        - path: { type: PathPrefix, value: /api/v1/workspaces/runs }
        - path: { type: Exact, value: /workspace-machines/connect }
        - path: { type: Exact, value: /runner }
        - path: { type: Exact, value: /session }
      timeouts: { request: 20m }
    - matches:
        - path: { type: PathPrefix, value: / }
```

**Images and identity.** A namespace pull Secret or AKS kubelet identity lets cluster nodes pull the backend and frontend images. A private OCI chart needs separate Argo CD pull access. Pin the signed supervisor and workload images installed in the guest separately. [Private registry setup](https://github.com/gaia-framework/gaia-infrastructure/blob/HEAD/gitops/examples/private-helm/README.md)

For hosted Azure Computers, set `workers.maintenance.enabled: true` and create a dedicated ServiceAccount named by `workers.maintenance.serviceAccountName`. The chart runs the existing maintenance entrypoint in one Deployment. The combined workers continue running the other consumers. Keep the stock `maintenance.enabled` environment binding and `MAINTENANCE_HOST_MODE=dedicated-worker` in the distributed configuration. The chart enables maintenance on its dedicated worker and disables it on the API and combined workers. The split-Secret example gives maintenance the JWT verifier settings. If maintenance needs additional private environment settings, point `componentEnvSecretNames.maintenance` to a dedicated Secret that also contains those verifier settings. Keep the allocator credential on the dedicated identity or certificate volume.

On AKS, enable the OIDC issuer and Workload Identity. Annotate the dedicated ServiceAccount with the allocator's `azure.workload.identity/client-id`. Federate its exact subject `system:serviceaccount:<namespace>:<service-account>` at that issuer with audience `api://AzureADTokenExchange`. Set the maintenance pod label `azure.workload.identity/use: "true"`. The Azure webhook projects a rotating assertion and sets `AZURE_FEDERATED_TOKEN_FILE` on that pod. Configure `workspace-execution.hostedAzure.allocatorCredential` with `kind: workload-identity` and `tokenFile: ${AZURE_FEDERATED_TOKEN_FILE:-/var/empty/gaia/no-allocator-token}`. Other roles can load the same configuration with an unmounted path. Only the maintenance worker receives the projected token. Scope the identity's role to the managed guest resources and required subnet and gallery operations. For certificate-based deployments, mount the private Secret read-only through `workers.maintenance.volumes` and `workers.maintenance.volumeMounts`, then configure `kind: certificate` and its `certificatePath`. [AKS Workload Identity](https://learn.microsoft.com/en-us/azure/aks/workload-identity-deploy-cluster) · [Hosted Computer identity](https://github.com/gaia-framework/gaia-framework/blob/HEAD/infra/azure/computers/HOSTED.md)

Verify the installed route from the owner's browser. Start a fresh workspace, return a file, take and return desktop control, and check that another signed-in owner is denied on each API replica. HTTPS is the default desktop transport. A LiveKit-enabled profile also requires the guest and viewer to reach signaling and media, including TURN on restricted networks, and the backend to reach the room API. Test owner sign-out and publisher shutdown through that route. [Desktop streaming configuration and checks](./azure/personal-computers.md#enable-livekit-on-selected-computers)

For an existing K3s cluster, follow the [local Kubernetes recipe](https://github.com/gaia-framework/gaia-infrastructure/blob/HEAD/gitops/local/README.md). For Azure, the [AKS stack](https://github.com/gaia-framework/gaia-infrastructure/blob/HEAD/terraform/azure/stacks/aks/README.md) can provision the cluster. After installing the chart, test access through your ingress, replace an API replica and confirm the original Computer retains a test file after it wakes.

In this deployment, workspace files live on each Computer’s DATA disk. The cluster’s persistent volumes serve GAIA’s own dependencies. To run a headless workspace in a pod with a retained volume, configure an optional workspace pool. [Kubernetes workspace pool setup](kubernetes-workspaces.md)

### Who controls the replica count?

The distributed profile enables an HPA for the API. Helm omits the API Deployment's
`spec.replicas`, so a normal upgrade preserves the count chosen by Kubernetes.
Set `autoscaling.minReplicas` and `autoscaling.maxReplicas` to control its bounds.
The chart sizes workers separately through `workers.combined.replicaCount` or
`workers.groups.<name>.replicaCount`.

With `autoscaling.enabled=false`, set the API's `replicaCount` in your release
values. A manual `kubectl scale` can conflict with the next Helm upgrade when
the live count differs from those values. To keep the new count, update the values
to match before upgrading. When switching an existing release from fixed sizing
to HPA, plan the [replica ownership handoff](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#migrating-deployments-and-statefulsets-to-horizontal-autoscaling)
to avoid a temporary drop to one replica.

## 2. Prepare the chart and image

The source chart has locked PostgreSQL and local voice-media dependencies:

```sh
helm repo add bitnami https://charts.bitnami.com/bitnami
helm dependency build charts/gaia-backend
helm lint charts/gaia-backend
```

[`helm dependency build`](https://helm.sh/docs/helm/helm_dependency_build/) restores
the versions in `Chart.lock`. Use `dependency update` only when updating the chart's
dependencies. If the download fails, check access to the chart repository. Disabled
subcharts are still required to load the source chart.

Select an image repository and immutable release tag or digest accessible to the
cluster. Replace the example image repository and all-zero digest with your image
selection. Release packaging sets the chart's version and `appVersion`; the source
values are development defaults.

For a source-built image on kind, use a non-`latest` local tag and load it into that
specific cluster:

```sh
docker build -f docker/Dockerfile.base -t gaia-base:local .
docker build -f apps/backend/Dockerfile \
  --build-arg BASE_IMAGE=gaia-base:local -t gaia-backend:local .
kind load docker-image gaia-backend:local --name gaia-demo
```

For another cluster, push the image to a registry the cluster can pull from.

### Private registry access

Host-side `docker login` does not authenticate Kubernetes nodes. Use workload
identity or registry integration where supported, or create a
namespace-local pull Secret from a protected Docker config file:

```sh
kubectl create namespace gaia --dry-run=client -o yaml | kubectl apply -f -
kubectl -n gaia create secret generic gaia-registry \
  --type=kubernetes.io/dockerconfigjson \
  --from-file=.dockerconfigjson=/path/to/private/registry-config.json
```

Follow the [Kubernetes private-image guide](https://kubernetes.io/docs/tasks/configure-pod-container/pull-image-private-registry/).
The file must contain usable registry authentication; a config containing only a
desktop credential-helper reference is insufficient. Add this to your final values
only when using that Secret:

```yaml
imagePullSecrets:
  - name: gaia-registry
```

## 3. Prepare runtime configuration and credentials

Create the namespace if it does not already exist:

```sh
kubectl create namespace gaia --dry-run=client -o yaml | kubectl apply -f -
```

Copy `charts/gaia-backend/examples/runtime-config.yaml` to your deployment directory.
Set your public URLs in its `config.production.local.yaml` data. For example:

GAIA builds account-confirmation links from `apiBaseUrl` and `apiBasePath`.
Set these to the HTTPS address and path the browser uses to reach the API.
Set the web client and WebAuthn origins to the frontend's exact HTTPS origin,
including its port when applicable. The packaged defaults use localhost for
development. Existing installations should keep their current passkey relying
party ID when changing deployment configuration so registered passkeys still work.

```yaml
apiBaseUrl: https://api.gaia.example.com
apiBasePath: /api/v1
publicApiBaseUrl: https://api.gaia.example.com/api/v1
useHttps: false # Pod HTTP; the Gateway/Ingress terminates public HTTPS.
allowedOrigins: https://chat.gaia.example.com
frontendBaseUrl: https://chat.gaia.example.com
frontendAllowedUrls:
  - https://chat.gaia.example.com
gaiaAccessMode: restricted
auth:
  webauthn:
    rpId: chat.gaia.example.com
    origins:
      - https://chat.gaia.example.com
  clients:
    web:
      allowedOrigins:
        - https://chat.gaia.example.com

notifications:
  push:
    apns:
      enabled: false
    windows:
      enabled: false
```

Place this configuration under the ConfigMap's `config.production.local.yaml`
data key. Keep its name `gaia-runtime-config` and namespace `gaia` to match the
example values. Enable the providers you need in the backend configuration and
store their credentials in Secrets. Set `defaultModel` to a model exposed by one
of your enabled providers.

This example disables Apple and Windows push notifications; configure their
credentials before enabling them.

Leave one-shot runtime execution and Workspaces disabled until you have configured
their execution services. They require separate infrastructure; mounting the host
Docker socket into the backend grants it control over the host's containers.

### Optional browser tools

Before enabling Puppeteer, test Chromium with the actual pod security
context and container runtime on each eligible node pool. Require sandboxing
with `tools.puppeteer.requireSandbox: true` in the backend configuration.
Leave the tool disabled on hosts that cannot start Chromium sandboxed.

The [Docker Compose profile](./self-hosted.md#chromium-sandbox) uses Docker's
profile format. Kubernetes runtimes have their own defaults. If your cluster
requires a custom [Kubernetes seccomp profile](https://kubernetes.io/docs/reference/node/seccomp/),
install a compatible profile on every eligible node before selecting it with
`Localhost`. The chart shares its security context across workloads, so check
the rendered API, worker and migration manifests before deploying.

### Generate and import authentication keys

Follow [Authentication Setup](./authentication-setup.md) and
[Initial Owner Bootstrap](./owner-bootstrap.md). For a source checkout:

```sh
yarn install --immutable
yarn build:backend
export GAIA_PRIVATE_DIR=/path/to/private/gaia-auth
umask 077
mkdir -p "$GAIA_PRIVATE_DIR"
yarn workspace @gaia-framework/backend auth:keys generate \
  --output-dir "$GAIA_PRIVATE_DIR"
```

Use an empty output directory and restrict access with filesystem permissions or
ACLs. The generated JSON contains private keys and HMAC secrets. Keep it out of Git
and ConfigMaps. For a local standalone installation, convert it to an environment
file:

```sh
node --input-type=module - "$GAIA_PRIVATE_DIR/auth-runtime-secrets.json" \
  "$GAIA_PRIVATE_DIR/kubernetes.env" https://api.gaia.example.com <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const [bundle, destination, issuer] = process.argv.slice(2);
const values = {
  ...JSON.parse(readFileSync(bundle, 'utf8')),
  JWT_ISSUER: issuer,
  PASSWORD_RESET_TOKEN_HMAC_KEY: randomBytes(32).toString('base64url'),
  EMAIL_CONFIRMATION_TOKEN_HMAC_KEY: randomBytes(32).toString('base64url'),
  IDENTITY_LINK_TOKEN_HMAC_KEY: randomBytes(32).toString('base64url'),
  BLOB_STORAGE_DELIVERY_SIGNING_KEY: randomBytes(32).toString('base64url'),
  GAIA_AUTH_EMAIL_ENABLED: 'true',
  USE_HTTPS: 'false',
  HOST: '0.0.0.0',
};

writeFileSync(destination, Object.entries(values)
  .map(([key, value]) => `${key}=${value}`).join('\n') + '\n',
  { flag: 'wx', mode: 0o600 });
NODE
```

The issuer must match the public API origin without a trailing slash. Edit this
private file to add `INITIAL_OWNER_EMAIL` and a strong `INITIAL_OWNER_PASSWORD`
from your password manager, plus credentials for enabled providers. Keep each
`NAME=value` on one line, without shell `export` syntax. Then import it:

```sh
kubectl -n gaia create secret generic gaia-backend-env \
  --from-env-file="$GAIA_PRIVATE_DIR/kubernetes.env" \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -f /path/to/your/deployment/runtime-config.yaml
```

For production, import credentials from a secret manager through External Secrets
or Secrets Store CSI. Distributed deployments use separate signing and verification
Secrets, as described below. Reuse signing and HMAC keys across upgrades; generate
new keys only as part of a planned rotation.

## 4. Install a persistent standalone backend

Copy `examples/values-standalone.yaml`, `examples/values-standalone-filesystem.yaml`
and `examples/filesystem-pvc.yaml` from the chart into your deployment directory.
The PVC is created independently so `helm uninstall` does not delete it. Choose
an appropriate StorageClass in the copied PVC if there is no default, and ensure
the volume is writable by the backend's UID 10001. A suitable CSI driver can apply
group ownership using the following final overlay:

```yaml
# /path/to/your/deployment/values.yaml
image:
  repository: gaia-backend
  tag: local
  digest: "" # Clear the all-zero digest inherited from the example.
  pullPolicy: IfNotPresent
podSecurityContext:
  fsGroup: 10001
```

This example uses the image built and loaded into kind in step 2. For a registry
deployment, set your repository and immutable digest/tag, and add a pull Secret if
required. Standalone SQLite uses one replica and no HPA; use distributed mode for
multiple replicas.

```sh
kubectl apply -f /path/to/your/deployment/filesystem-pvc.yaml
kubectl -n gaia get pvc gaia-standalone-data
helm lint charts/gaia-backend \
  -f /path/to/your/deployment/values-standalone.yaml \
  -f /path/to/your/deployment/values-standalone-filesystem.yaml \
  -f /path/to/your/deployment/values.yaml
helm template gaia-backend charts/gaia-backend --namespace gaia \
  -f /path/to/your/deployment/values-standalone.yaml \
  -f /path/to/your/deployment/values-standalone-filesystem.yaml \
  -f /path/to/your/deployment/values.yaml > /path/to/your/deployment/rendered.yaml
helm upgrade --install gaia-backend charts/gaia-backend --namespace gaia \
  -f /path/to/your/deployment/values-standalone.yaml \
  -f /path/to/your/deployment/values-standalone-filesystem.yaml \
  -f /path/to/your/deployment/values.yaml --wait --timeout 10m
```

Maps merge across values files; arrays replace earlier arrays. In particular, do
not replace `extraEnv` with a partial list that removes persistence or distributed
settings. Store credentials in Secrets rather than values files.
Some StorageClasses delay PVC binding until a pod is scheduled, so an initial
`Pending` claim can be normal; an unscheduled pod requires investigating its events.

## 5. Verify readiness, then configure HTTPS

```sh
kubectl -n gaia rollout status deployment/gaia-backend --timeout=10m
kubectl -n gaia get pods,services,pvc
kubectl -n gaia port-forward service/gaia-backend 3001:3001
```

In another terminal:

```sh
curl --fail http://127.0.0.1:3001/health/live
curl --fail http://127.0.0.1:3001/health/ready
```

Use another local port if 3001 is already in use. These checks confirm backend
startup. Use the configured public HTTPS URLs for browser login and native client
authorization; authentication cookies require HTTPS.

### Gateway API

Install a supported Gateway implementation and its CRDs using its official guide.
The chart creates an HTTPRoute, not the controller, Gateway, DNS records or TLS
certificate. Create a Gateway in namespace `gaia` with an HTTPS
listener named `https`, hostname `api.gaia.example.com`, and certificate Secret.
Follow the [Gateway TLS guide](https://gateway-api.sigs.k8s.io/guides/user-guides/tls/).
For certificate files already obtained through your PKI:

```sh
kubectl -n gaia create secret tls gaia-api-tls \
  --cert=/path/to/private/fullchain.pem --key=/path/to/private/key.pem
```

For example:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: gaia-public
  namespace: gaia
spec:
  gatewayClassName: REPLACE_WITH_INSTALLED_GATEWAY_CLASS
  listeners:
    - name: https
      hostname: api.gaia.example.com
      port: 443
      protocol: HTTPS
      tls:
        mode: Terminate
        certificateRefs:
          - kind: Secret
            name: gaia-api-tls
      allowedRoutes:
        namespaces:
          from: Same
```

Add a final Helm values file containing:

```yaml
httpRoute:
  enabled: true
  parentRefs:
    - name: gaia-public
      sectionName: https
  hostnames:
    - api.gaia.example.com
  rules:
    - matches:
        - path:
            type: PathPrefix
            value: /
ingress:
  enabled: false
```

Apply the Gateway, repeat the same `helm upgrade --install` command with this file
last, and verify Gateway/HTTPRoute conditions are accepted and resolved. Create
DNS records for the controller's external address. Keep the route at `/` without
stripping API, OAuth metadata or WebSocket paths. Configure the controller's
streaming/WebSocket support, idle timeouts and buffering for long-lived calls.

On kind, a controller's LoadBalancer Service needs a local load-balancer
implementation to obtain an external address. For local route testing, follow the
controller's port-forward instructions instead. Send requests with the configured
hostname and TLS server name; a request to `https://localhost` will not match these
hostname routes. Public access still requires DNS and a reachable controller address.

### Existing Ingress controller

Alternatively, disable `httpRoute` and use:

```yaml
httpRoute:
  enabled: false
ingress:
  enabled: true
  className: REPLACE_WITH_INSTALLED_INGRESS_CLASS
  hosts:
    - host: api.gaia.example.com
      paths:
        - path: /
          pathType: Prefix
  tls:
    - secretName: gaia-api-tls
      hosts:
        - api.gaia.example.com
```

Your controller must already exist. Configure its DNS, TLS and streaming policies;
the chart does not install cert-manager or obtain certificates. Set backend
`TRUST_PROXY` environment configuration for the actual trusted proxy topology,
with network controls preventing bypass, so rate limits see the correct client.
See [multi-instance rate limiting](./multi-instance.md#rate-limiting).

## 6. Connect the React frontend and clients

For a source-built frontend on kind:

```sh
docker build -f apps/frontend/Dockerfile -t gaia-frontend:local .
kind load docker-image gaia-frontend:local --name gaia-demo
```

Use `gaia-frontend:local` in the frontend manifest below. If your package registry
requires authentication, use the BuildKit secret described in step 2. For a remote
cluster, push the image to its registry and configure pull credentials as needed.

Deploy the React frontend separately using the matching frontend image and expose
it at `https://chat.gaia.example.com`. Its container listens on port 80 and requires
these runtime environment variables:

| Frontend variable | Example |
| --- | --- |
| `SERVER_NAME` | `chat.gaia.example.com` |
| `API_URL` | `http://gaia-backend.gaia.svc.cluster.local:3001` (internal backend origin, without `/api/v1`) |
| `VITE_API_BASE_URL` | `https://api.gaia.example.com` (browser-reachable origin) |
| `VITE_API_BASE_PATH` | `/api/v1` |
| `VITE_GAIA_AUTH_EMAIL_ENABLED` | `true` while email sign-in is enabled |

`API_URL` configures the frontend Nginx proxy; `VITE_API_BASE_URL` configures the
browser. A browser cannot resolve Kubernetes Service DNS. Replace `cluster.local`
if your cluster uses another domain. Configure additional frontend authentication
flags only for methods enabled in the backend. The admin frontend is also a
separate deployment with its own configuration.

Copy the
[frontend Deployment/Service example](https://github.com/gaia-framework/gaia-framework/blob/main/charts/gaia-backend/examples/frontend.yaml)
into your deployment directory. Replace its image, hosts and cluster domain; add
namespace-local pull credentials when needed. The stock frontend image writes
Nginx/runtime configuration during startup, so restricted platforms need a
compatible image and security settings. Then apply it independently of Helm:

```sh
kubectl apply -f /path/to/your/deployment/frontend.yaml
kubectl -n gaia rollout status deployment/gaia-frontend --timeout=10m
```

For Gateway API, add a second HTTPS listener to the `gaia-public`
Gateway: name `web-https`, hostname `chat.gaia.example.com`, port 443, with its own
matching TLS certificate Secret and same-namespace routes allowed. Apply a separate
frontend route:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: gaia-frontend
  namespace: gaia
spec:
  parentRefs:
    - name: gaia-public
      sectionName: web-https
  hostnames:
    - chat.gaia.example.com
  rules:
    - matches:
        - path:
            type: PathPrefix
            value: /
      backendRefs:
        - name: gaia-frontend
          port: 80
```

With an Ingress controller, create an independent Ingress mapping the frontend
hostname to `gaia-frontend:80`. Backend-chart routes always target the backend;
adding a frontend hostname to them does not serve the React app.

Complete the [authentication guide](./authentication-setup.md) and the relevant
[Google](./google-sign-in.md) / [Entra](./azure/azure-ms-entra.md) guide before using
those sign-in methods. Check discovery/JWKS, login, refresh, logout and an actual
GAIA Run through the public routes. Native clients must use the public API and
their registered redirects, not a pod address or port-forward.

After owner bootstrap completes and you have verified owner sign-in, remove
`INITIAL_OWNER_EMAIL` and `INITIAL_OWNER_PASSWORD` from your secret manager or
environment file, then update the Kubernetes Secret. For the standalone example,
repeat the Secret import and restart the backend during a maintenance window.

The chart uses rolling updates. With the example
[ReadWriteOnce volume](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#access-modes), a replacement
pod scheduled on another node can wait indefinitely for the old pod to release the
volume. Stop the old pod before starting its replacement:

```sh
kubectl -n gaia scale deployment/gaia-backend --replicas=0 && \
kubectl -n gaia wait --for=delete pod \
  -l app.kubernetes.io/instance=gaia-backend,app.kubernetes.io/component=api \
  --timeout=5m && \
kubectl -n gaia scale deployment/gaia-backend --replicas=1 && \
kubectl -n gaia rollout status deployment/gaia-backend --timeout=10m
```

Wait for pod deletion to succeed before scaling back to one. If a GitOps controller
manages the Deployment, pause reconciliation during this procedure. Distributed
API pods can use `kubectl rollout restart` without this standalone stop/start step.

Keep email sign-in enabled until the owner has another working sign-in method.
SMTP delivery is configured separately. Never regenerate the auth key bundle just
to remove bootstrap inputs.

## 7. Move to distributed operation

Back up standalone data and plan its migration before changing the runtime profile.
Selecting PostgreSQL does not copy a SQLite database. Prepare:

1. External PostgreSQL and Redis reachable from every API and worker.
2. An Azure Blob Storage account with a private container (the examples use
   `private`) and access from every replica. Create the container before installing;
   cloud mode checks that it exists but does not create it.
3. The common persistence/provider Secret plus separate API issuer and worker /
   migration verifier Secrets from the [example Secret contract](https://github.com/gaia-framework/gaia-framework/blob/main/charts/gaia-backend/examples/README.md#secret-contract).
4. An immutable backend image, sufficient cluster resources and metrics-server for HPA.

Azurite mode is development-only and is rejected when `NODE_ENV=production`.

`POSTGRES_DATABASE_URL` maps to `database.postgres.host`: set it to the database
hostname, such as `gaia-postgres.gaia.svc.cluster.local`. Configure the user,
password, database name and `POSTGRES_PORT` separately; the port defaults to 5432.
Enable PostgreSQL TLS with `POSTGRES_DATABASE_SSL_ENABLED=true` when required by
your database service. `REDIS_URL` takes a full Redis connection URI.

Copy `charts/gaia-backend/examples/values-distributed.yaml` into your deployment
directory and replace its image placeholders. Load the chart's distributed defaults
before your values file:

```sh
helm upgrade --install gaia-backend charts/gaia-backend --namespace gaia \
  -f charts/gaia-backend/values-distributed.yaml \
  -f /path/to/your/deployment/values-distributed.yaml \
  --wait --timeout 15m
```

### Watchers and queue selection

Pin an image that includes the watcher migrations, and use the same application image and runtime configuration for the API and its workers. SQL stores watcher definitions, observations and delivery state. The queue provider determines where due work runs.

| Deployment | Helm configuration | Where the scheduler runs |
| --- | --- | --- |
| Standalone, memory queues | Default single API pod. Set `QUEUE_PROVIDER=memory` explicitly if Redis is enabled for other services. | In the API process |
| Standalone, Redis and BullMQ | Layer `charts/gaia-backend/examples/values-standalone-bullmq.yaml` over your standalone values. Supply the shared PostgreSQL and Redis connections. The profile enables Redis routing so the worker can send commands to devices connected to the API. | In a second container in the same pod. The chart uses a recreate rollout and separate readiness probes. |
| Distributed, Redis and BullMQ | Load `values-distributed.yaml`. Use the combined worker or include `scheduler` when splitting workers into groups. | In the worker Deployment assigned the scheduler role |

Keep the `device-events` role for connected-device input and the `runs` role for watchers that start a Run. Extended applications must register the observation tools in the worker entrypoint as well as the API. If you also host Temporal for other workflows, GAIA's scheduler still owns watcher checks.

For GitOps, provision the runtime and component Secrets before the Application sync. Enable `migrations.job.enabled` to run the chart's migration hook before the workload rollout. Use the worker verifier Secret on the worker when using component-scoped signing keys. Allow the worker to reach the configured database, Redis, model and observation sources.

After sync, create a once-only watcher on a stable read with a known matching value and choose a quiet first check. In **Check history**, verify a starting observation followed by one **Match found** entry with a **Delivered** receipt. For a device source, send the advertised event from the bound device and stream. A healthy API alone cannot verify those paths.

### Using a custom backend image

The API, workers and enabled Jobs use the same application image. The API uses the image's own startup command. Set `workers.combined.workingDir`, `command` and `args` to run your compiled worker with the same application registrations as the API.

Both Jobs run as the configured container user (UID 10001 by default). Give that user write access to configured log, temporary and data directories that the application uses.

Both Jobs use the **`gaia-backend` executable installed by `@gaia-framework/backend-core`**. They inherit your image's working directory. For an application installed under `/app`, expose its local binaries in the final image:

```dockerfile
WORKDIR /app
ENV PATH="/app/node_modules/.bin:${PATH}"
```

| Job | Default command | When to use it |
| --- | --- | --- |
| `migrations.job` | `gaia-backend migrate` | Apply pending GAIA schema migrations before the API and workers roll out. Enabled in the distributed profile. |
| `objectStoragePreparation.job` | `gaia-backend prepare-local-object-storage` | Create a missing filesystem target in standalone mode, or a development Azurite container. Distributed mode requires shared storage. Provision managed Azure Blob containers separately. This Job is disabled by default. |

The distributed profile enables the migration Job. Setting `migrations.job.enabled: false` in your values restores automatic migration on API and worker startup. With the Job enabled, scaling starts Pods in validation mode. Both paths honor [application-owned migrations](../core-concepts/database.md#application-owned-tables) registered in the backend configuration.

Before upgrading the chart, run `gaia-backend --help` in the exact image you will deploy. If an older image lacks the executable, keep its existing Job `workingDir`, `command` and `args` explicitly in your values until you update the image. The same overrides support apps with their own database migrations or initialization steps. The package also exports `migrateGaiaDatabase(options)` and `prepareLocalObjectStorage()` for programmatic use.

### Verify the rollout

If you scaled the standalone Deployment to zero for data migration, restore its
API replica count after the upgrade:

```sh
kubectl -n gaia scale deployment/gaia-backend --replicas=2
```

An [HPA does not resume a target scaled to zero](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#implicit-maintenance-mode-deactivation).
Check both Deployments before sending traffic:

```sh
kubectl -n gaia rollout status deployment/gaia-backend --timeout=10m
kubectl -n gaia rollout status deployment/gaia-backend-worker --timeout=10m
```

The migration Job runs before the API/worker rollout; those pods then validate the
schema. Load any Gateway/Ingress values file last. Distributed mode uses BullMQ,
Redis routing/rate limits and durable events. See [Multi-Instance Backend](./multi-instance.md)
for dependency settings, shutdown/drain, recovery, pool sizing and troubleshooting.

For GitOps, follow the [Argo CD guide](./argocd.md). Create required Secrets before
syncing GAIA, including those used by the pre-sync migration Job.

## 8. Enable voice and other optional capabilities

Use [Live hosting](../using-gaia/live/live-hosting.md) and
[voice operations](../using-gaia/live/live-voice-operations.md) before enabling GPT
Live. Configure the provider, transport, LiveKit Cloud or separately hosted LiveKit,
recording/storage and network requirements for the selected mode. The optional
`voiceMedia` dependency manages GAIA workers with stable per-worker endpoints,
credentials, certificates and spool storage; see its
[chart README](https://github.com/gaia-framework/gaia-framework/blob/main/charts/gaia-voice-media/README.md).

Before production, verify the features enabled in your installation: upload,
download and delete a file; run a model request; execute a queued job; and test
worker recovery. For voice, also check call setup, audio and reconnection.

## 9. Upgrade, recover and remove

Back up the database and object storage before upgrades. Set the new image and
render/lint the chart with the same values files and order used for installation.

### Persistent standalone deployments

Schedule downtime for upgrades, rollbacks and configuration restarts. Stop the
backend and wait for its pod to terminate before starting the replacement:

```sh
kubectl -n gaia scale deployment/gaia-backend --replicas=0 && \
kubectl -n gaia wait --for=delete pod \
  -l app.kubernetes.io/instance=gaia-backend,app.kubernetes.io/component=api \
  --timeout=5m
```

Continue only after the wait succeeds. Pause GitOps reconciliation during manual
scaling if it manages this Deployment. Then repeat the step 4
`helm upgrade --install` command with the new image and your existing values files;
the configured replica count restores one backend pod. For a configuration-only
restart, scale back to one as shown in step 6.

To roll back, stop the backend and wait in the same way, then select a previous
release revision:

```sh
helm -n gaia history gaia-backend
helm -n gaia rollback gaia-backend PREVIOUS_REVISION --wait --timeout 10m
```

A Helm rollback does not undo database migrations or restore data. Check that the
previous image supports the current schema, or restore from your backup.

### Distributed deployments

Repeat `helm upgrade --install` with the distributed values files. API and worker
Deployments use rolling updates; do not apply the standalone scale-to-zero procedure.
Check the migration Job, readiness and the application checks above after rollout.
The same database compatibility requirement applies to rollbacks.

ConfigMap and Secret values are read at startup. Restart the pods after changing
external configuration if a Deployment update has not already triggered a rollout.

### Uninstall

Remove the Helm release when it is no longer needed:

```sh
helm -n gaia uninstall gaia-backend
```

The independently created PVC, Secrets, ConfigMap and external services remain.
Delete them only after deciding what data to retain. Deleting a kind cluster also
destroys its local storage, even if its PVC was outside the Helm release.

## Troubleshooting

To schedule workspace pods on operator-provided nodes, use the [native workspace pool guide](kubernetes-workspaces.md). Installing the GAIA API or workers with Helm leaves workspace placement under the operator's existing profile settings.

| Symptom | Check |
| --- | --- |
| Missing chart dependencies | Run `helm dependency build` from the matching source checkout; check repository access. |
| `ImagePullBackOff` | Replace the placeholder digest, verify registry access and namespace-local `imagePullSecrets`; for kind, load the exact tag into the correct cluster. |
| PVC `Pending` / pod unscheduled | Inspect StorageClass, delayed binding, access mode, quota and pod/PVC events. |
| SQLite/blob permission errors | Verify PVC mount and UID/group 10001 access; check the storage driver's ownership behavior. |
| Live but not ready | Inspect `/health/ready`, logs, migration status and dependency connectivity. |
| Migration Job failed | Inspect Job logs and database access; fix the cause instead of disabling schema validation. |
| HTTPS route unavailable | Check controller installation, Gateway/Route conditions or Ingress class, TLS Secret and DNS. |
| Login, streaming or native redirects fail | Check canonical HTTPS origins, issuer, CORS/client origins, proxy behavior and registered redirects. |

```sh
kubectl -n gaia get pods,jobs,services,pvc
kubectl -n gaia get events --sort-by=.metadata.creationTimestamp
kubectl -n gaia describe deployment gaia-backend
kubectl -n gaia logs deployment/gaia-backend --tail=100
```

Remove credentials and personal data from logs before sharing them.
