---
sidebar_position: 3
---

# Voice in an application using GAIA packages

An **application consumer** is a project that installs GAIA packages, such as a custom backend
built with `createGaiaBackend()`. This is separate from the **external hosting mode**, which means
that a separately launched process owns media. An application consumer can choose any of the
three hosting modes.

This walkthrough adds voice to an already configured GAIA backend. Retain its authentication,
database migrations, model providers, tool registrations, approvals and object storage. The YAML
examples are additions or overrides, not a replacement for the application's complete configuration.
Merge settings under existing keys rather than adding duplicate `ai` or `voiceMedia` sections.

## Choose who starts media

| Mode | Start the application | Who starts media? | Native runtime needed in API installation? |
| --- | --- | --- | --- |
| supervised | Normal application command | Framework starts a child Node process automatically | Yes |
| inline | Application command with `--expose-gc` | Framework starts media inside that Node process | Yes |
| external | Normal application command, plus a separately managed worker | Your worker command, Docker or Kubernetes | No; the worker installation needs it |

Hosting and client transport are independent. The examples use app WebSocket audio without
LiveKit. For app WebRTC, use the [self-hosted or Cloud LiveKit settings](../../core-concepts/live.md#configure-the-app-transport)
with any qualified hosting arrangement. The native media host still uses WebRTC to reach GPT-Live
when the client uses WebSocket audio.

## Packages and application entrypoint

Use Node 24. Install the backend package in the application that hosts GAIA:

```sh
yarn add @gaia-framework/backend-core
```

Keep the existing application's TypeScript/ESM setup and framework peer dependencies. The snippets
below also use `dotenv` for development environment loading; install it if the application does not
already have an equivalent environment bootstrap:

```sh
yarn add dotenv
```

`backend-core` declares the native runtime in `optionalDependencies`. A normal package install
attempts to install it transitively; the general application does not need a second dependency entry.
The runtime remains a separate package and is loaded only in the process that hosts native audio.
An installation may omit optional packages or fail to install a native library. In that case disabled
voice and external-only APIs remain usable, while inline/supervised voice fails early with a diagnostic.
Do not ignore that diagnostic or advertise a local host as ready. Repair the optional installation or
configure authenticated external workers. The worker installation must contain the runtime.

Windows uses the Windows native packages. Native Linux hosting uses the qualified Debian/glibc
environment in [the hosting guide](live-hosting.md#container-targets). Installing the package does not
make Alpine a supported native host. The standard framework image uses Debian for every hosting mode. Existing custom Alpine
images may host disabled-voice or external-only APIs, but are not qualified native media hosts.

Keep the voice runtime version compatible with the installed backend. Commit the application lockfile and install it on the operating system that will host the native runtime.

Example layout, retaining the application's other source/configuration:

```text
your-app/
  package.json
  tsconfig.json
  config.yaml
  config.local.yaml         # ignored local overrides
  .env                     # ignored development credentials
  src/
    env.ts
    index.ts
    workers/
      voice-media.ts       # needed only for a custom standalone worker command
  build/                   # output from your application's compiler
```

`src/env.ts` loads development credentials before framework initialization. Production supplies
environment variables through the process/container manager:

```ts
import * as dotenv from 'dotenv';

if (process.env.NODE_ENV !== 'production') {
  dotenv.config();
}
```

For an application that lets GAIA own the server/process lifecycle, `src/index.ts` can be:

```ts
import './env.js';
import { initializeGaiaTelemetry } from '@gaia-framework/backend-core/instrumentation';

await initializeGaiaTelemetry();

try {
  const { startGaiaBackend } = await import('@gaia-framework/backend-core');

  // Pass the application's existing tools/providers/options here, if any.
  await startGaiaBackend();
} catch (error) {
  console.error('Backend startup failed:', error);
  process.exit(1);
}
```

Keep a builder-based application on its existing API; use the [builder lifecycle example](#applications-using-the-builder-api)
below instead of replacing its custom routers or tool options.

Add these scripts to the application's `package.json` (adjust `build` if its output directory differs):

```json
{
  "type": "module",
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "start": "node build/index.js",
    "start:inline-voice": "node --expose-gc build/index.js",
    "worker:voice-media": "node --expose-gc build/workers/voice-media.js"
  }
}
```

The compiler must include `src/**/*.ts`, with `rootDir: src`, `outDir: build`, and compatible
ESM/NodeNext settings. Consumers compile their own application against packaged GAIA JavaScript
and declarations. They do not run the framework monorepo's `build:backend-dependencies` script.

## Supervised: start only your application

Add the following to the application's normal YAML. If it already uses PostgreSQL, retain that
configuration instead of the SQLite example:

```yaml
runtime:
  deploymentMode: standalone
  processRole: combined
database:
  type: sqlite
  sqlite:
    filename: ./data/gaia.sqlite
ai:
  llm:
    providers:
      openai:
        apiKey: ${OPENAI_API_KEY}
  speech:
    live:
      enabled: true
      clientTransport: websocket
      recordingSpoolDirectory: ./data/voice-spool
voiceMedia:
  worker:
    mode: supervised
```

Supply `OPENAI_API_KEY` through the environment or the ignored development `.env`. This is the
GPT-Live provider credential; keep the existing Azure/other backend-model selections independently.
Current task coordination, durable request context and conversational intake apply automatically.
Keep the resolver profile, backend-model choices and transport configuration; do not add rollout settings.

From the application root, create the writable `data` directory, run the application's normal
migration/setup procedure, and start:

```sh
yarn build
yarn start
```

The framework resolves its installed `@gaia-framework/backend-core/workers/voice-media` export
and launches it with Node `--expose-gc`. The child inherits the environment and working directory,
receives explicit `--config` arguments, reports readiness, and is stopped by the backend lifecycle.
No application-owned worker URL or manually launched second terminal is needed.

Supervised media needs the same PostgreSQL database or a SQLite file both processes can open.
SQLite `:memory:` cannot be shared across processes. Memory job queues are still supported.
Recordings additionally require the normal object-storage configuration and recording permissions;
the spool is persistent staging for unfinalized audio, not a substitute for object storage.

## Inline: one Node process

Keep the same application code and change the YAML hosting mode:

```yaml
voiceMedia:
  worker:
    mode: inline
```

Then start the main process with the required flag:

```sh
yarn build
yarn start:inline-voice
```

The script supplies `--expose-gc`; the YAML selects inline hosting. Both are required. The backend
bootstrap loads native media inside the current process and passes its existing DI services and
database connection to the shared media host. It does not execute `src/workers/voice-media.ts`
or start a child. Stopping voice does not destroy the database/logger/storage services it borrowed.

Inline requires standalone deployment and the combined API/worker role. SQLite memory/file and
PostgreSQL use the existing connection. A native crash can terminate the whole backend process;
use supervised or external hosting when that process isolation is required.

## External: start a worker independently

For this local two-process example, keep the existing standalone application/database setup and
change its YAML to:

```yaml
voiceMedia:
  worker:
    mode: external
    endpoints:
      - ws://127.0.0.1:9010
    sharedSecret: ${VOICE_MEDIA_WORKER_SHARED_SECRET}
```

Configure both processes with the same private, randomly generated shared secret of at least
32 characters. For example, generate a value locally using:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Store that value through the local credential mechanism; never commit it. For the worker, also set:

```dotenv
GAIA_VOICE_MEDIA_HOST=127.0.0.1
GAIA_VOICE_MEDIA_PORT=9010
```

The fixed port must match the API endpoint. Without an explicit port, a directly launched worker
uses an ephemeral port. These listener variables do not change the API's own HTTP port.

The application worker file is optional. It provides a familiar `worker:voice-media` script and a
place for application-specific environment setup; it contains no media implementation. Supervised
and inline hosting do not use it. To run an independent worker directly from the installed framework,
run this in the application directory with the external worker configuration above:

```sh
node --expose-gc --input-type=module -e "const { startVoiceMediaWorker } = await import('@gaia-framework/backend-core'); await startVoiceMediaWorker();"
```

The public `startVoiceMediaWorker()` launcher owns configuration, telemetry, native startup, drain
and signal handling. Importing the function alone does not start media or load native libraries.
The packaged `workers/voice-media` entrypoint remains available for supervised startup and calls
the same launcher. The lower-level `startGaiaVoiceMediaWorker` factory API remains unchanged.
Production credentials must be supplied through the deployment environment. This direct command
and the thin application wrapper launch the same framework worker.

`src/workers/voice-media.ts` is a thin standalone entrypoint:

```ts
import '../env.js';

const { startVoiceMediaWorker } = await import('@gaia-framework/backend-core');

await startVoiceMediaWorker();
```

Build the application once. After its migration owner has applied the schema, open two terminals
in the same application root with the required environment available:

| Terminal | Command | Result |
| --- | --- | --- |
| A | `yarn worker:voice-media` | Starts the independent native media process and its authenticated listener |
| B | `yarn start` | Starts the API and ordinary configured workers; API connects to the external media endpoint |

The API does not launch or restart that worker. Use the terminal/process manager for its lifecycle;
stopping the API alone leaves an independently managed worker running. Framework worker bootstrap
handles worker signals, recording drain and native cleanup. It validates/waits for schema, but starts
no migrations, API, schedulers or Run workers.

The native runtime must be installed for terminal A. It can be absent from a separate API-only
installation. Both processes need consistent database/provider/storage settings, and each media
worker needs its own persistent writable spool. For production, supply component-specific worker
credentials; do not copy API signing or initial-owner secrets into the media environment.

Loopback `ws://` is for the same-machine example. Remote workers require trusted `wss://` endpoints
and a TLS listener/proxy, as supplied by the [media chart](live-hosting.md#one-helm-installation).
Setting `GAIA_VOICE_MEDIA_HOST=0.0.0.0` alone does not add TLS. Configure individual worker addresses,
not a generic load-balanced endpoint: the separate control/audio channels must reach the same worker.
Distributed API deployments additionally retain GAIA's PostgreSQL, Redis/BullMQ, shared-storage and
migration-owner requirements. An external worker on the same PC does not itself require switching
the whole application to distributed mode.

## Applications using the builder API

Applications such as [gaia-example-app](https://github.com/gaia-framework/gaia-example-app) can retain their existing options and routers. This is an
alternative `src/index.ts`; the two relative imports are the application's own existing modules:

```ts
import './env.js';
import { initializeGaiaTelemetry } from '@gaia-framework/backend-core/instrumentation';

await initializeGaiaTelemetry();

const { createGaiaBackend } = await import('@gaia-framework/backend-core');
const { createBackendOptions } = await import('./backendOptions.js');
const { registerRouters } = await import('./routers/registerRouters.js');

const backend = createGaiaBackend(createBackendOptions())
  .configureRouters(registerRouters);

const starting = backend.start();
let stopping: Promise<void> | undefined;

const stop = () => {
  stopping ??= starting.catch(() => undefined).then(() => backend.shutdown());

  void stopping.then(
    () => process.exit(0),
    error => {
      console.error('Backend shutdown failed:', error);
      process.exit(1);
    }
  );
};

process.once('SIGTERM', stop);
process.once('SIGINT', stop);

try {
  await starting;
} catch (error) {
  console.error('Backend startup failed:', error);
  await (stopping ??= backend.shutdown()).catch(error => console.error('Startup cleanup failed:', error));
  process.exit(1);
}
```

The builder does not install process signal handlers on behalf of an embedding application. If the
application already has shutdown handling, call `backend.shutdown()` there instead of installing
a second set. In supervised mode this also stops the child; in inline mode it drains media before
releasing shared backend services. A custom `voiceMedia.workerEntrypoint` remains available, but
normal consumers should omit it and use the packaged default.

## Configuration paths and verification

Launch these examples from the application root so relative database, spool and `.env` paths agree.
`GAIA_FRAMEWORK_CONFIG_DIR` changes where YAML is located; it does not change the process working
directory. Production can use absolute storage paths.

Without `--config`, normal layers are `config.yaml`, `config.<environment>.yaml`, `config.local.yaml`
and `config.<environment>.local.yaml`, followed by environment overrides. Explicit `--config` paths
replace that default file list. To select both base and local files explicitly, use:

```sh
yarn start --config config.yaml --config config.local.yaml
```

Supervision forwards those arguments to the child. For an independent external worker, pass the
same intended paths to its command yourself, or provide its separate component configuration.
No voice-specific config filename is mandatory.

Use a compatible GAIA browser/native client with its existing authentication and voice flow; these
backend examples do not replace the client call UI. Start a call, wait for Ready, exercise a tool and
its approval, end the call, then check original replay/history and graceful process shutdown.
Follow the [qualification checklist](live-voice-operations.md#qualification-checklist) and review
[known limits](live-voice-operations.md#known-limits). Installing a package does not qualify a deployment;
test the actual consumer source and installed package versions. Local tests do not qualify Azure hosting.

## Fresh state for this unreleased cleanup

Earlier experimental policy records are not supported by this cleanup. Start qualification on a fresh
database, or drain and inventory the explicitly authorized development conversations and their dependent
Runs, snapshots, approvals, voice state, media references and queued work before resetting them.
Conversation deletion alone does not imply Run deletion. Preserve accounts, credentials, devices,
settings, global prompts and unrelated storage. Never drop a shared database or empty a bucket for this.

The current conversational intake does not retain an incomplete new request as a pending task. A fresh
handoff or explicit submission can interpret an answer against conversation history. Accepted work still
supports exact approval, clarification holds, correction, cancellation, bounded continuation and recovery.

## Consumer containers

Use the Framework's Debian base image when building an application that hosts native voice. Pin the base tag or digest, install the app's dependencies on Debian and build its own entrypoint. The shared base provides Chromium, FFmpeg and supporting system libraries. Copying an Alpine `node_modules` tree into a Debian image can break native modules.

Enable `--expose-gc` in the Node process that hosts media. With supervised or inline hosting, start the application normally. For external hosting, run the `voice-media` image or your application's media worker in a separate process with access to its writable data and spool directories. Preserve any application-specific environment or telemetry preload in the worker command. See [Voice media hosting](live-hosting.md#container-targets).
