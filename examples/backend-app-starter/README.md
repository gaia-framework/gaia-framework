# GAIA Backend App Starter

This starter composes a backend with `@gaia-framework/backend-core` and registers application-owned tools. It uses workspace dependencies so changes to framework contracts are checked during the build.

The starter is intentionally local and disposable:

- SQLite uses `:memory:` by default.
- Redis is disabled.
- Queues use the in-memory provider.
- Runtime execution is disabled.
- Semantic memory indexing is disabled; durable memory can still use baseline and lexical behavior when the memory tool is enabled.
- No real secrets are committed.

Data resets whenever the process restarts. Use this for learning and extension tests, not durable production data.

## What This Demonstrates

```text
Your backend app
  -> @gaia-framework/backend-core
    -> GAIA API/server/runtime
  -> custom tool specs
  -> @gaia-framework/example-tools
```

The example registers two toy tools:

- `get_news`
- `get_jokes`

It also imports `createTools` from the public entrypoint of
[`../tool-package`](../tool-package/README.md). That private example package adds a
status lookup and an approval-required message action. The injected demonstration
client performs no network requests or message delivery. Its tool ID `package_demo`
is enabled explicitly in `config.yaml`.

The standalone process uses `startGaiaBackend({ tools })` so GAIA installs its normal
SIGINT/SIGTERM shutdown handlers. Apps embedding the builder own process signal
handling and must call `backend.shutdown()` themselves.

After building backend-core and the tool package, run
`yarn workspace @gaia-framework/backend-app-starter test` to check actual startup and
managed shutdown in a child process. The test generates ephemeral authentication
keys and uses an in-memory database and an OS-assigned port; it makes no provider calls.

An app outside the monorepo would install its own published tool package normally;
`workspace:*` is only the local workspace dependency. The example's README covers
peer dependencies, client ownership, cancellation and the optional plugin factory.

For device enrollment, host installation, custom tools and firmware ownership in an external app,
see [Connected devices in your application](../../docs/docs/using-gaia/connected-devices-in-your-app.mdx).

## Run It

From the monorepo root:

```powershell
yarn install
yarn workspace @gaia-framework/backend-core build
yarn workspace @gaia-framework/example-tools build
yarn workspace @gaia-framework/backend-app-starter build
yarn workspace @gaia-framework/backend-app-starter start
```

Before starting an API process, generate an ES256 access-token key ring and the dedicated refresh/CSRF HMAC keys:

```powershell
yarn workspace @gaia-framework/backend auth:keys generate --output-dir ./.private/auth-keys
```

Load the generated runtime values through environment variables or a secret manager. Do not commit the generated private key or secret bundle.

The start script uses this folder as `GAIA_FRAMEWORK_CONFIG_DIR`, so it loads:

```text
examples/backend-app-starter/config.yaml
```

By default the backend listens on:

```text
http://localhost:3001
```

Smoke check:

```powershell
Invoke-WebRequest http://localhost:3001/health
```

Expected response:

```text
OK
```

## Configuration

The committed `config.yaml` is meant to run without Postgres, Redis, external object storage, email, or external workers.

Use environment variables for quick overrides:

```powershell
$env:PORT="3011"
$env:API_BASE_URL="http://localhost:3011"
yarn workspace @gaia-framework/backend-app-starter start
```

For personal local overrides, create:

```text
examples/backend-app-starter/config.local.yaml
```

That file is ignored by git. Use it for local ports, frontend URLs, auth providers, model keys, or persistent SQLite paths.

Example persistent SQLite override:

```yaml
database:
  type: sqlite
  sqlite:
    filename: ./data/backend-app-starter.sqlite
```

Do not commit real secrets, API keys, tokens, or local database files.

## Optional GAIA Prompt Customization

The starter automatically uses the default framework prompts bundled in `@gaia-framework/backend-core`. An app can optionally own its GAIA system message by reading a local Markdown file and passing its content to `startGaiaBackend(...)` or `createGaiaBackend(...)`:

```ts
import { readFile } from "node:fs/promises";

const defaultSystemMessage = await readFile(
  new URL("../resources/prompts/system.md", import.meta.url),
  "utf8",
);

const { startGaiaBackend } = await import("@gaia-framework/backend-core");
await startGaiaBackend({
  tools,
  promptOverrides: { defaultSystemMessage },
});
```

Apps using the fluent builder can call the same feature directly:

```ts
import { createGaiaBackend } from "@gaia-framework/backend-core";

const backend = createGaiaBackend()
  .addTools(tools)
  .setPromptOverrides({ defaultSystemMessage });

await backend.start();
```

Both `defaultSystemMessage` and `memoryMessagePrefix` are optional, independent overrides. Any omitted value continues using the framework-bundled default.

This is separate from prompts or instructions that users create through GAIA's UI. Do not put secrets in system-prompt files.

## When To Use This Example

Use this starter when you want to learn how an app can customize backend-core with tools, providers, or app-owned backend behavior.

Use the connected-device examples for device runtimes:

- `examples/connected-device-starter`
- `examples/embedded-wifi-starter`
- `examples/gateway-component-starter`
- `examples/custom-device-action-starter`

Use a full app/workbench repo for production deployment shape, frontend integration, Pi hardware, camera, motion, media, and rules.
