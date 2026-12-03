---
sidebar_position: 1
---

# Voice hosting

Voice stays disabled by default. Hosting does not change client delegation, Run-owned tools,
approvals, model selection or client transport.

| Mode | Ownership | Constraints |
| --- | --- | --- |
| inline | Borrows the backend's DI services and database connection | Standalone combined process, Node 24 with `--expose-gc`; native crashes can terminate the API |
| supervised | Backend launches and supervises a packaged child | Default when enabled; PostgreSQL or a SQLite file accessible to both processes |
| external | Process manager launches independent media workers | Authenticated individual endpoints; required for distributed deployment |

Qualify the chosen storage, hosting and transport combination in your environment using the
[deployment checklist](live-voice-operations.md#qualification-checklist).

## Startup and configuration

Use normal `config.yaml` or ignored `config.local.yaml`:

```yaml
ai:
  speech:
    live:
      enabled: true
      clientTransport: websocket
voiceMedia:
  worker:
    mode: supervised
database:
  type: sqlite
  sqlite:
    filename: ./data/gaia.sqlite
```

WebSocket clients need no LiveKit server. Native media still connects to the provider over WebRTC.
Client WebRTC instead uses existing self-hosted or Cloud LiveKit settings in
[the Live guide](../../core-concepts/live.md). Hosting never silently changes transport.

```sh
yarn build:backend
yarn workspace @gaia-framework/backend start
```

Dependency compilation is ordered centrally; each package retains its own tsconfig. The application
needs no worker URL. The framework resolves `@gaia-framework/backend-core/workers/voice-media`
from its installed package and launches it with `--expose-gc`. The child inherits environment,
working directory and explicit `--config` arguments. `GAIA_FRAMEWORK_CONFIG_DIR` and normal
configuration precedence remain in force. Relative database, certificate and spool paths resolve
from the same working directory in parent and child.

The recording spool holds audio awaiting durable finalization. For persistent deployments, set
`ai.speech.live.recordingSpoolDirectory` to the hosting instance's writable persistent storage;
the default is an operating-system temporary directory. Keep it available while the host runs and
while recovery has pending work. Deleting it can lose unfinalized audio and interrupt recovery.
Completed recordings in object storage are separate from this staging directory.

For one process, set `voiceMedia.worker.mode: inline` and run:

```sh
yarn workspace @gaia-framework/backend start:inline-voice
```

An external consumer uses `node --expose-gc build/index.js` with its own entrypoint. No V8 flags
are changed dynamically. SQLite `:memory:` works only inline through the existing connection.
Supervised media supports memory queues, but cannot share an in-memory database.

## Installed consumers

The [application consumer walkthrough](live-consumers.md) contains complete startup code,
package scripts, YAML changes and commands for all three modes, including a two-terminal external
worker example and builder-owned shutdown. A consumer is an application using GAIA packages;
it can choose inline, supervised or external hosting.

Both `startGaiaBackend(options)` and `createGaiaBackend(options).start()` resolve the packaged
default launcher. Install compatible versions containing this support. Voice-disabled and
external-only API installations do not load native media; the process hosting media requires it.
A normal backend-core install brings the runtime transitively as an optional dependency, without a
second application declaration. Optional installation failure is not permission to start local voice
without the runtime.
The actual consumer project builds its own code against compiled GAIA packages, independently of
the framework monorepo build scripts.

An embedded application's existing lifecycle must call `backend.shutdown()`; see the
[builder example](live-consumers.md#applications-using-the-builder-api). Custom entrypoint overrides
remain supported for applications that deliberately replace process bootstrap.

## Container targets

All targets use `apps/backend/Dockerfile`:

| Target | Contents | Default process |
| --- | --- | --- |
| final (default) | Debian, Chromium, FFmpeg, ordinary backend tools and native voice | Backend with `--expose-gc` |
| voice-media | Debian media runtime | External worker with `--expose-gc` |

The standard backend image supports disabled voice, inline, supervised and external hosting.
Live remains disabled until configured. Single-container installations use the normal backend;
distributed installations add the independent `voice-media` workload. Ordinary worker command
and entrypoint overrides remain available.

Build the shared base first and pass that exact image to the backend build:

```sh
docker build -f docker/Dockerfile.base -t gaia-base:local .
docker build -f apps/backend/Dockerfile --build-arg BASE_IMAGE=gaia-base:local -t gaia-backend:local .
docker build -f apps/backend/Dockerfile --target voice-media -t gaia-voice-media:local .
```

All installation/build stages use Node 24 on Debian Bookworm. Native dependencies are installed
on Debian, never copied from an Alpine installation. The full backend inherits browser/media
utilities from the shared base; the dedicated media target keeps only its native runtime libraries.
Native notices and private-file exclusions remain. Supply secrets and writable storage at runtime,
and pin compatible image identities in production. Feature branches validate without publishing.

### Migrating consumers from Alpine

The new shared base is Debian. Consumers must update their build stages and replace any `apk`
commands with Debian package installation; changing only the final `FROM` is insufficient.
Keep the consumer's own entrypoint, backend-core dependency and normal YAML configuration.
The automatic optional dependency supplies the native runtime package; configured local voice
still requires its successful installation and initialization.

For an application image, pin the shared base and install and build your application against it. Set the runtime user, configure signal handling and make its data and spool directories writable. Test startup, a complete call and graceful shutdown on the intended deployment platform.

## One Helm installation

`charts/gaia-backend` is the standard entrypoint. Its optional media dependency uses the same
templates as independent installations. Disabled voice requires no media images, secrets or PVCs.

```yaml
voiceMedia:
  enabled: true
  replicas: 2
  image:
    repository: your-registry/gaia-voice-media
    digest: sha256:REPLACE_WITH_QUALIFIED_IMAGE_DIGEST
  existingConfigMap: gaia-media-env
  existingSecret: gaia-media-credentials
  auth:
    existingSecret: gaia-media-channel
    key: VOICE_MEDIA_WORKER_SHARED_SECRET
  tlsSecret: gaia-media-tls
```

Enabling the dependency selects external media and generates per-pod API endpoints. The same
auth Secret/key supplies API and media. Media credentials must contain only database, provider
and storage permissions, without API signing or initial-owner credentials. Media `runtimeConfig`
optionally mounts a normal YAML override independently of API-specific configuration.

TLS certificates must cover every generated
`<release>-voice-media-<ordinal>.<release>-voice-media.<namespace>.svc.<cluster-domain>` name.
Use a trusted issuer, or mount its CA and configure `NODE_EXTRA_CA_CERTS` through existing
environment/volume options. Scale only with matching certificate coverage. Each worker owns
a separate spool PVC; independent workers must never share one writable spool.

Standalone inline/supervised installs enable `voice.enabled`, select `voice.mode` and the complete
backend image, leaving `voiceMedia.enabled: false`. Independently managed external workers use
`voice.mode: external`, `voice.endpoints` and `voice.authSecretName`.

The ordinary distributed profile still requires PostgreSQL, Redis/BullMQ, shared storage and its
migration owner. Media validates/waits for schema and never migrates it.

The backend runs as UID/GID `10001`; the dedicated media image and chart retain `1000` for
existing media volumes. PostgreSQL and object storage do not require matching local UIDs.
A standalone setup sharing a SQLite file across containers must explicitly give both processes
write access to the database, its journal directory and recording storage, for example by running
the media container as `10001:10001` with correctly owned mounted directories. Do not change
an existing volume's ownership without checking its current deployment.

## Existing release ownership

Do not enable the dependency over an independently owned StatefulSet without an explicit transfer:

1. Record rendered names, PVC UIDs, images, endpoints and Helm/Argo ownership.
2. Stop admissions and drain sessions; retain recording recovery evidence.
3. Disable reconciliation of the old owner without deleting workloads or PVCs.
4. Render the new release using `voiceMedia.fullnameOverride` to preserve resource names.
5. Deliberately transfer Helm ownership/Argo tracking, preserving service selectors and claim
   templates. Review the precise diff before applying it.
6. Verify the same PVC UIDs and replay/history. Retire the old release only after checking its
   deletion behavior. Retain rollback ownership instructions.

This is operator-controlled migration, never automatic adoption.

## Lifecycle and qualification

Readiness distinguishes ready, draining and capacity exhaustion. Liveness stays healthy when full.
Channels remain pinned to the admitted generation; restart does not replay microphone buffers or
execute tools. Shutdown blocks admissions, awaits session finalization and durable retirement,
then cleans native handles. Inline never destroys borrowed services.

Local Docker/Kubernetes results do not qualify Azure App Service. Physical microphone/headset
audibility, spoken interruption and final-word replay still require human checks.

## Current policy and source qualification

Enabling Live selects the current coordination, request-context and conversational-intake behavior.
There are no public policy-version toggles or saved-policy compatibility branches. Earlier experimental
voice state requires a controlled development reset before activation; see the [consumer guide](live-consumers.md#fresh-state-for-this-unreleased-cleanup).
Do not mix API/worker builds using incompatible contracts. Preserve protocol versions, task revisions,
epochs, generation ownership and the normal migration-owner arrangement.

Package build order is connected-device protocol, voice runtime, backend-core, then the framework app.
The root build script owns that order. A direct backend-core workspace build uses the same dependency
sequence; an installed consumer compiles only its own application. Runtime publication precedes any
backend-core release that references the new runtime version.
