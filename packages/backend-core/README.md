# @gaia-framework/backend-core

Compose a GAIA backend with application-owned tools, providers, plugins and routes. The package supplies API services, persistence, workers and configuration loading; the consuming application owns startup and deployment settings.

## Deployment commands

Installing this package provides the `gaia-backend` executable. Run it from the application's working directory with the same runtime configuration and environment as the backend. From a Yarn project, use `yarn gaia-backend migrate` to apply pending GAIA database migrations. Use `yarn gaia-backend prepare-local-object-storage` to ensure the configured filesystem target or development Azurite container exists. The migration runner tracks applied migrations, and storage preparation reuses an existing target.

In a container, put the application's local package binaries on `PATH` (for example, `ENV PATH="/app/node_modules/.bin:${PATH}"`). The Helm Jobs can then invoke `gaia-backend` directly. No global install or application-owned command files are required. Provision managed object storage separately. The stock backend keeps its original script paths for deployments using older chart versions. Applications that need custom setup can call the exported `migrateGaiaDatabase(options)` or `prepareLocalObjectStorage()` functions.

The migration command honors `database.migrations.mode`. Use `auto` in the migration process to apply pending files. The chart sets this for its migration Job and uses `validate` in the API and worker Pods when the Job is enabled. To include tables owned by your app, set `database.migrations.application.directory` to its runnable migration directory and `tableName` alongside it to its own Knex history table. Both startup and the Job read this registration. See the [database migration guide](https://github.com/gaia-framework/gaia-framework/blob/develop/docs/docs/core-concepts/database.md#application-owned-tables).

## Project Structure

- `core/` – Domain models, application services and infrastructure adapters for AI capabilities.
- `modules/` – Bounded contexts such as authentication, users and connected devices.
- `infrastructure/` – Process composition, servers, routing and dependency injection.
- `shared/` – Contracts and technical primitives shared across contexts.

Runtime configuration files are owned by the consuming app, not by `backend-core`.
`backend-core` provides the config loader, schema, merge rules, and parsing/runtime services.

For tests: prefer creating a `ConfigService` from an in-memory object (no filesystem).
Package-local fixtures like `config.test.yaml` may exist for *config-loader integration tests* and local development, but unit tests should not require any config file to be present.

## Using As A Package

External consumers should use the backend builder directly from `@gaia-framework/backend-core`.

For device enrollment, host installation, custom action tools and generated firmware ownership,
see [Connected devices in your application](https://docs.gaiaframework.com/docs/using-gaia/connected-devices-in-your-app).

### Recommended: Preload Startup (`--import`)

For production-style startup, prefer a small preload module that runs before the main app entrypoint.

`telemetry/instrumentation.ts`

```ts
import "dotenv/config";
import { initializeGaiaTelemetry } from "@gaia-framework/backend-core/instrumentation";

await initializeGaiaTelemetry();
```

`package.json`

```json
{
  "scripts": {
    "start": "node --import ./build/telemetry/instrumentation.js build/index.js"
  }
}
```

`index.ts`

```ts
import { tools } from "./tools.js";
import { createGaiaBackend } from "@gaia-framework/backend-core";

(async () => {
  try {
    console.log("Starting GAIA backend...");

    const backend = createGaiaBackend();
    backend.addTools(tools);

    await backend.start();
  } catch (err: any) {
    console.error("Fatal error during backend startup:", err);
    process.exit(1);
  }
})();
```

This is the safest option for external builder consumers because the preload runs before the main app module is evaluated, which preserves telemetry-first import ordering without forcing the main app file to use dynamic imports.

For builder-based external apps, `initializeGaiaTelemetry()` is usually the right primitive. It resolves config from files when needed, starts OpenTelemetry early, and then the later backend builder/runtime preparation can reuse the same file-based config resolution path.

The contract is strict: the preload or bootstrap file must run before any app module that directly or transitively imports `@gaia-framework/backend-core`, Winston, OpenTelemetry-instrumented HTTP clients/servers, or other modules you expect auto-instrumentation to patch. If one of those modules is imported first, OpenTelemetry may miss the patch point and trace/log correlation can become partial or absent.

### Also Supported: Explicit Bootstrap File

If the consuming app needs more startup orchestration, use an explicit bootstrap file instead of a preload.

`start.ts`

```ts
import "dotenv/config";
import { initializeGaiaTelemetry } from "@gaia-framework/backend-core/instrumentation";

await initializeGaiaTelemetry();

await import("./index.js");
```

`index.ts`

```ts
import { tools } from "./tools.js";
import { createGaiaBackend } from "@gaia-framework/backend-core";

(async () => {
  try {
    console.log("Starting GAIA backend...");

    const backend = createGaiaBackend();
    backend.addTools(tools);

    await backend.start();
  } catch (err: any) {
    console.error("Fatal error during backend startup:", err);
    process.exit(1);
  }
})();
```

In this setup, the consuming app owns its runtime config files and environment variables, while `backend-core` provides the builder, runtime internals, and config parsing/validation.

## Framework prompts

`backend-core` ships its default GAIA system message, memory-context prefix, conversation-recap policy, and optional code-review policies as public, version-controlled Markdown resources under `resources/prompts`. They are included in the npm package and loaded once during process startup, so normal consumers do not need to copy or configure prompt files.

User-saved prompts, assistant instructions, conversation instructions, request instructions, and realtime instructions remain runtime data and are not read from these framework resources.

Code review uses `code-review-agent.md`, `code-review-verifier.md`, and `code-review-report.md`. These module-owned policies are not part of `promptOverrides`: their immutable bundle hash participates in durable review identity, while repository customization is supplied by trusted base-revision `AGENTS.md` files. A prompt change therefore requires a fresh review or rerun and cannot silently continue queued work created under the old policy.

Applications can replace the general assistant prompt defaults through the backend builder. The
code-review policies above are immutable framework resources and are not part of that override
surface:

```ts
import { readFile } from "node:fs/promises";
import { createGaiaBackend } from "@gaia-framework/backend-core";

const defaultSystemMessage = await readFile(
  new URL("../resources/prompts/system.md", import.meta.url),
  "utf8",
);

const backend = createGaiaBackend({
  promptOverrides: { defaultSystemMessage },
});

await backend.start();
```

The equivalent fluent builder form is:

```ts
import { readFile } from "node:fs/promises";
import { createGaiaBackend } from "@gaia-framework/backend-core";

const defaultSystemMessage = await readFile(
  new URL("../resources/prompts/system.md", import.meta.url),
  "utf8",
);
const memoryMessagePrefix = await readFile(
  new URL("../resources/prompts/memory-context.md", import.meta.url),
  "utf8",
);
const conversationRecapInstructions = await readFile(
  new URL("../resources/prompts/conversation-recap.md", import.meta.url),
  "utf8",
);

const backend = createGaiaBackend().setPromptOverrides({
  defaultSystemMessage,
  memoryMessagePrefix,
  conversationRecapInstructions,
});

await backend.start();
```

`setPromptOverrides(...)` can replace each field independently. An omitted field continues using the Markdown default bundled with `backend-core`.

`conversationRecapInstructions` is trusted policy for the optional source-grounded recap generator. A custom policy should continue treating transcript content as untrusted data, require exact quotes and message IDs, prohibit tools/actions, and require structured-only output. Deterministic authorization, canonical hash checks, and citation validation remain enforced in code, but weak prompt policy can reduce recap quality.

`memoryMessagePrefix` is trusted application policy supplied as plain text. Markdown is a convenient authoring format, but GAIA does not parse or require Markdown syntax. The override should explain how the model must use memory records, including that records are contextual data rather than instructions. It should not contain `<memory_context>` or `<memory>` elements, placeholders, or actual memory records. GAIA always generates the bounded XML structure and escapes its user-owned contents after the policy prefix.

Durable memory uses a small deterministic baseline plus the bounded `search_memories` tool. Semantic projections are indexed asynchronously and are isolated from the generic knowledge-base embedding table. Configure the baseline, search mode, model, and inline/dedicated worker under `memory.context`, `memory.search`, and `memory.indexing`; `auto` mode preserves lexical search when embeddings are unavailable. The full operational contract is documented in the framework Memory guide.

An alternative Markdown layout does not cause an error by itself. Startup validation rejects invalid values such as blank, oversized, or NUL-containing content, but the consuming application owns the policy's meaning. A weak or contradictory override can weaken model guidance even though ownership checks, escaping, and context bounds remain enforced by GAIA.

Pass prompt content rather than a filesystem path. This keeps file resolution and deployment ownership in the consuming app. Overrides are validated and fixed when the backend is prepared; they cannot be changed while the process is running. Framework and application prompt resources must never contain credentials, tokens, or other secrets.

Use the preload pattern when the app only needs GAIA-managed startup. Use the bootstrap-file pattern when the app needs extra startup orchestration such as secret loading, mode selection, or app-specific diagnostics before the main module runs.

Builder-only startup is still functionally supported, but external apps that care about telemetry-safe startup should preload `initializeGaiaTelemetry()` before importing their main app module.

Initialize `@gaia-framework/backend-core/instrumentation` before importing the main backend package surface so OpenTelemetry can patch logging and other auto-instrumented modules before they are loaded.

In practice, that means your executable should not import app modules that themselves import `@gaia-framework/backend-core` until after the preload has executed or the bootstrap file has awaited `initializeGaiaTelemetry()`. The preload pattern is easiest because it lets your normal app entrypoint keep static imports while still guaranteeing the correct order.

### Router Registration Lifecycle

Routers can be registered before `start()` is called.

```ts
const backend = createGaiaBackend()
  .configureRouters((builder) => {
    builder.registerRouter('/custom-router', customRouter);
    builder.registerRouter(customRouter2);
  });

await backend.start();
```

The important detail is that `registerRouter()` does **not** read `apiBasePath` immediately.

Instead, it records the router registration and queues the actual `app.use(...)` call until the backend is prepared. During startup, `backend-core` initializes the real `ConfigService`, normalizes `apiBasePath`, stores it on the builder instance, and then flushes the queued router mounts.

The builder does not fall back to global runtime state or load config files on its own for router mounting. The mount path is derived only from the builder's own prepared runtime state.

That means the effective runtime behavior is still config-driven:

- `registerRouter('/custom-router', router)` mounts at `apiBasePath + '/custom-router'`
- `registerRouter(router)` mounts at `apiBasePath`

Examples:

- Local config `apiBasePath: /api/v1` mounts `/api/v1/custom-router`
- Production config `apiBasePath: v1` mounts `/v1/custom-router`

This keeps consumer code ergonomic while avoiding config file access during builder configuration time.

This is intentional: router registration is a declaration-time concern, while `apiBasePath` resolution is a runtime-preparation concern.

Advanced integrations can still call `backend.prepare()` when they need the prepared Express app before listening, but the normal consumer path is `createGaiaBackend(...).start()`.

### Custom Worker Script Pattern

For custom worker or daemon entrypoints, keep the import order the same as the built-in app entrypoints: initialize instrumentation first, then import the main backend surface.

```ts
import "dotenv/config";
import { initializeGaiaTelemetry } from "@gaia-framework/backend-core/instrumentation";

await initializeGaiaTelemetry();

const { startRunsWorker } = await import("@gaia-framework/backend-core");

await startRunsWorker();
```

That sequence matters. `initializeGaiaTelemetry()` starts OpenTelemetry before the backend runtime graph is imported. Delaying the main backend import until after that keeps Winston and other auto-instrumented modules patchable before they are constructed.

### Module Format Compatibility

`@gaia-framework/backend-core` is currently published as an ESM package.

That means:

- ESM consumers work with normal `import` syntax
- CommonJS consumers cannot reliably use `require('@gaia-framework/backend-core')`

Why CommonJS fails today:

- the package root resolves to an ESM entrypoint
- that entrypoint pulls in the backend runtime graph
- part of that graph depends on `lru-cache`'s ESM build, which uses top-level `await`
- Node does not allow `require()` to load an async ESM graph

If a consuming app is compiled as CommonJS, use one of these approaches:

1. Convert the consuming app to ESM (`"type": "module"` and `module: "NodeNext"` or equivalent)
2. Use dynamic `import('@gaia-framework/backend-core')` from CommonJS instead of `require()`

If dual-package support is needed again, `backend-core` will need an actual CommonJS build/output path rather than pointing `require` at the same ESM files.

## External Tools: Enablement (Registry-Owned)

Tool enablement is owned by the backend runtime (the `ToolRegistry`), not by `BaseTool`.
External tools do **not** need to inject `ConfigService` just to participate in enable/disable logic.

### Config keys

Enablement is resolved in this order:

1. Tool override (if the tool provides one)
2. `tools.capabilities.<toolId>.enabled`
3. `tools.defaults.enabled` (defaults to `true` if not set)

### BaseTool example (no config injection)

```ts
import { BaseTool } from "@gaia-framework/backend-core";
import type { FunctionToolSchema } from "@gaia-framework/backend-core";

export class HelloWorldTool extends BaseTool {
  id = "hello";
  description = "Says hello";

  getFunctionMappings() {
    return {
      hello: async (args: { name?: string }, _userId: string) => {
        const name = args?.name ?? "world";
        return `Hello, ${name}!`;
      },
    };
  }

  getSchemas(): FunctionToolSchema[] {
    return [
      {
        name: "hello",
        description: "Return a greeting",
        parameters: {
          type: "object",
          properties: { name: { type: "string" } },
        },
      },
    ];
  }
}

// Enable/disable via config:
// tools.capabilities.hello.enabled: true|false
```

### ToolSpec example (override enablement without DI)

```ts
import type { ToolSpec } from "@gaia-framework/backend-core";

export const helloSpec: ToolSpec = {
  id: "helloSpec",
  description: "Hello via ToolSpec",

  // Optional override:
  // - boolean: force on/off
  // - function: dynamic enablement
  isEnabled: () => process.env.ENABLE_HELLO_SPEC === "true",

  functions: [
    {
      schema: {
        name: "hello_spec",
        description: "Return a greeting",
        parameters: {
          type: "object",
          properties: { name: { type: "string" } },
        },
      },
      handler: async (args: { name?: string }, _userId: string) => {
        return `Hello, ${args?.name ?? "world"}!`;
      },
    },
  ],
};

// Register either ToolSpec objects or Tool instances:
// backend.addTools([helloSpec, new HelloWorldTool()]);
```

### Forcing enablement from a Tool class

If you want to force enablement in code (instead of config), implement `getEnabledOverride()`:

```ts
export class AlwaysOnTool extends HelloWorldTool {
  getEnabledOverride() {
    return true;
  }
}
```

## Boot Order Contract

When an external builder app starts a GAIA-backed process, the boot order is intentional:

1. Load environment variables first.
2. Call `initializeGaiaTelemetry()` from `@gaia-framework/backend-core/instrumentation`.
3. Only then import and start the backend runtime or create the backend builder.

This ordering matters because OpenTelemetry auto-instrumentation must be initialized before the backend runtime graph is loaded. On shutdown, long-running processes should also call `shutdownGaiaTelemetry()` during their graceful-exit path so traces and logs can flush before the process exits.

The important failure mode is transitive early import. If `index.ts` imports `./tools`, and `./tools` imports `@gaia-framework/backend-core` before the preload or bootstrap runs, instrumentation has already lost the race. Keep the preload/bootstrap as the first code that can touch the instrumented runtime graph.

### Bootstrap-Safe vs Runtime-Backed APIs

Some exported helpers are safe to use during bootstrap, and some are only valid after the backend runtime has been initialized.

- Bootstrap-safe: `createGaiaBackend()`, builder configuration methods like `addTools()` and `registerRouter()`, and plain `console` logging in the entrypoint
- Runtime-backed: `services.logger`, `services.config`, and any helper that resolves objects from the active DI container

Container-backed helpers that are commonly used during router declaration, such as `authMiddleware()`, are implemented lazily so consumers can define routers before calling `backend.start()`.

Entry points should still avoid accessing `services.*` before startup. Use `console` during bootstrap, then use injected services or `services.*` after the runtime is initialized.

## Testing: Config Best Practices

- Unit tests should avoid `createConfigServiceFromFiles()` because it depends on `process.cwd()`, env vars, argv flags, and the local filesystem.
- Prefer `createConfigService({ ... })` (or `createConfig({ ... })`) from `src/config/config.ts` so tests are deterministic and don't require config files.

## Running the bundled application

The deployable backend lives in `apps/backend`. Follow the [local setup guide](https://github.com/gaia-framework/gaia-framework/blob/develop/docs/docs/getting-started/setup.md) for environment files, authentication keys, database setup, owner bootstrap, builds and health checks. Its [README](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/backend/README.md) covers application commands and container startup.

## Tests

Use the [development guide](https://github.com/gaia-framework/gaia-framework/blob/develop/docs/docs/getting-started/development.md) for Mocha unit/integration commands and opt-in acceptance. Unit tests should construct configuration in memory. File loading, environment layering and real resources belong in integration or explicit acceptance checks.

The YouTube fallback smoke command `yarn workspace @gaia-framework/backend-core smoke:youtube:ytdlp` requires FFmpeg, yt-dlp and network access. `GAIA_YOUTUBE_SMOKE_URL` selects the test video; ordinary unit tests stub subprocess execution.


### Recovery operator

The package includes `gaia-recovery` and the `@gaia-framework/backend-core/recovery/operator` entry point. Node.js 24.2 or newer is required. Import and `gaia-recovery --help` perform no installation, configuration, cloud or listener I/O.

`gaia-recovery --run-cold-authority` uses the original protected Linux operator installation at `/etc/gaia/recovery/cold-authority.json`. It supports genuine nonadmitting source FIRST and authenticated current accepted-state readback. An explicitly protected capture instruction may opt into independently qualified Q capture, whole-deployment byte preparation and `restoreInputStaging: true`; this authenticates and stages original composite backup bytes while the same original source/artifact/FD owners remain held. Staging returns `authenticated-restore-inputs-staged-unadmitted`; it is not recipient import, final A acceptance or admission.

The required independent Azure authority/source/recipient identities, protected original keys/certificates and complete fixed Windows/Python/reader installations are operator prerequisites, not inferred from a plan or generated by this command. Source and recipient Hyper-V hosts must be independent. The source execution reader requires its separately authenticated complete signed release; the ordinary agent in this checkout is not implicitly qualified as that reader. No restore or recovery fallback is enabled on ordinary backend startup.

Actual recipient receive/import/bootstrap, final whole-deployment map/readback, source retirement, final A acceptance and backend/native cold-origin admission remain unavailable. Preserve uncertain original operations and all existing guards; there is no automatic retry or rollback.

The private mTLS listener contract is distributed as `build/openapi/cold-recovery-authority.yaml`, separately from the public GAIA API.

The separate package-private `build/openapi/cold-recovery-blob.yaml` describes the actual A-owned source writer and source SAS-delivery listeners. Their dynamic Azure resource paths are validated by the shared bounded Blob parser and actual current enrollment/generation; recipient ingress stays closed. These listeners do not create recovery or admission authority.
