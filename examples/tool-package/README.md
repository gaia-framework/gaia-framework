# Packaged tools example

This private workspace demonstrates a reusable Node.js ESM tool package. It exports
`createTools(options)` and the optional `createPlugin(options)` from its public
entrypoint. The backend app starter consumes that entrypoint as a package, without
importing source files or framework internals.

The example contains a read-only status lookup and an approval-required message
action. Its client is injected by the application. The starter's demonstration
client performs no network requests and sends no messages.

## Use from an application

```ts
import { startGaiaBackend } from "@gaia-framework/backend-core";
import { createTools, type ExampleToolClient } from "@gaia-framework/example-tools";

// Implement this interface using your application's authenticated service adapter.
const client: ExampleToolClient = applicationClient;

await startGaiaBackend({ tools: createTools({ client }) });
```

Alternatively, register the plugin **instead of** adding the same tools directly:

```ts
import { createGaiaBackend, services } from "@gaia-framework/backend-core";
import { createPlugin } from "@gaia-framework/example-tools";

const backend = createGaiaBackend().registerPlugin(createPlugin({ client }), services);
await backend.start();
```

`startGaiaBackend` installs GAIA's process shutdown handlers for a standalone app.
The builder is an embeddable lifecycle: its host must call `backend.shutdown()`
during shutdown and arrange its own process signal handling.

Enable the tool through your application's configuration:

```yaml
tools:
  capabilities:
    package_demo:
      enabled: true
```

There is no package scanning or automatic registration. Import the exports you need
and explicitly pass the resulting tools or plugin to the builder. Use unique tool,
function and plugin names when combining packages. Named object plugins cannot be
registered twice on the same builder.

## Contracts and ownership

- The package has a `backend-core` peer dependency and imports its public types only.
  The consuming app supplies the framework and owns client creation, credentials,
  authorization, timeouts and shutdown. The client must authorize each operation
  using the trusted `userId`, rather than assuming that tool approval grants access
  to every recipient or resource.
- Handlers validate required text, size limits and unexpected arguments. Model
  arguments cannot override the authenticated user or conversation. Message text
  is preserved, including meaningful whitespace.
- Cancellation is checked before dispatch and passed to the client as `signal`.
  The client must honor that signal for in-flight work. Failures propagate without
  retries, because an external side effect may already have occurred.
- The message function declares `approval.mode: "always"`. GAIA's execution path
  enforces approval; directly invoking a handler bypasses that path. Approval and
  tool-enablement configuration remain operator-controlled. Display metadata only
  collapses the non-secret message body; it does not validate or redact output.
- Plugin registration is synchronous and records builder configuration. It does
  not open connections or read runtime-backed `services` before startup. There is
  no automatic asynchronous plugin initialization or disposal hook.

## Build and test

From the repository root, using Node 24 and the repository's Yarn version:

```sh
yarn install
yarn workspace @gaia-framework/backend-core build
yarn workspace @gaia-framework/example-tools test
yarn workspace @gaia-framework/backend-app-starter build
```

Tests use TypeScript and Node's test runner. They cover validation, context,
cancellation, failure propagation and factory isolation. A package test packs the
compiled files with Yarn, extracts them into a temporary consumer, type-checks its
public imports and runs its tool/plugin registration. The compiled framework peer
is linked from this checkout, so this is not an independent registry installation
or a live-provider approval acceptance test. No credentials or paid calls are used.

`files` and `exports` include compiled JavaScript and declarations rather than test
or source files. `private: true` prevents accidental publication of this example;
copy the pattern into your own package, choose its name/version and license, and
verify it against your supported published framework versions before publishing.
