# Framework plugins

A backend plugin is a synchronous registration function or an object with a
`register` method. It receives a `GaiaBackendBuilder` and `Services`, and can compose
tools, providers and routes through the builder's public API. A tool package does
not need a plugin: exporting a `ToolSpec[]` factory is enough for `.addTools()`.

## Function plugin

A function plugin registers its features directly. For example, in `greeting-plugin.ts`:

```ts
import type { GaiaBackendBuilder, Services } from "@gaia-framework/backend-core";

export function registerGreetingPlugin(builder: GaiaBackendBuilder, _services: Services): void {
  builder.addTool({
    id: "plugin_greeting",
    description: "A greeting supplied by a function plugin",
    functions: [{
      schema: {
        name: "plugin_say_hello",
        description: "Return a demonstration greeting.",
        parameters: { type: "object", properties: {}, additionalProperties: false },
      },
      handler: async () => "Hello from the function plugin",
    }],
  });
}
```

The callback receives the builder and services. This example only needs the builder;
it does not access runtime-backed services during registration.

## Object plugin with metadata

An object plugin has a `register` method and optional metadata. For example, in
`status-plugin.ts`:

```ts
import type { PluginObject } from "@gaia-framework/backend-core";

export const statusPlugin: PluginObject = {
  name: "demo-status-plugin",
  version: "1.0.0",
  description: "A status tool supplied by an object plugin",
  register(builder) {
    builder.addTool({
      id: "plugin_status",
      description: "Demonstration plugin status",
      functions: [{
        schema: {
          name: "plugin_get_status",
          description: "Read the demonstration plugin status.",
          parameters: { type: "object", properties: {}, additionalProperties: false },
        },
        handler: async () => ({ status: "available" }),
      }],
    });
  },
};
```

Names, versions and descriptions are optional metadata. The builder rejects
duplicate names for object plugins; versions do not select or install packages.

## Registration and lifecycle

```ts
import { createGaiaBackend, services } from "@gaia-framework/backend-core";
import { registerGreetingPlugin } from "./greeting-plugin.js";
import { statusPlugin } from "./status-plugin.js";

const backend = createGaiaBackend()
  .registerPlugin(registerGreetingPlugin, services)
  .registerPlugin(statusPlugin, services);

await backend.start();
```

The equivalent batch registration is
`.registerPlugins([registerGreetingPlugin, statusPlugin], services)`.
Enable the example tools through application configuration:

```yaml
tools:
  capabilities:
    plugin_greeting:
      enabled: true
    plugin_status:
      enabled: true
```

Registration runs immediately, before `.prepare()` or `.start()` initializes the
runtime. Record configuration during registration; access runtime-backed service
getters only when the runtime is initialized, such as inside a later tool handler.
Reading `services.logger` during registration can fail because no runtime exists yet.

Registration callbacks return `void`. The builder does not await asynchronous plugin
setup or manage plugin shutdown. The application owns external clients, credentials,
resource authorization and disposal. Do not start untracked connections in a plugin
registration callback.

The builder is intended for embedding: its host owns process signal handling and
must call `backend.shutdown()` when stopping. A standalone application that only
needs additional tools can use `startGaiaBackend({ tools })`, which installs GAIA's
process shutdown handlers. The backend app starter retains that entrypoint.

## Sharing tools in a package

Factories are optional: use one when a plugin needs injected tools or configuration.
The returned value is still a normal function or object plugin. For example:

```ts
import type { PluginObject, ToolSpec } from "@gaia-framework/backend-core";

export function createPlugin(tools: ToolSpec[]): PluginObject {
  return {
    name: "acme-tools",
    version: "1.0.0",
    description: "Application-owned Acme tools",
    register(builder) {
      builder.addTools(tools);
    },
  };
}
```

Register that factory's result with
`backend.registerPlugin(createPlugin(tools), services)`. The maintained package
example below instead accepts an application-owned client and creates its own tools.

Use an ordinary Node package with a compiled public entrypoint and declarations.
Keep `@gaia-framework/backend-core` as a peer dependency, import its public contracts,
and inject application-specific adapters into a factory. Consumers explicitly import
and register the exports; GAIA does not discover packages automatically.

The maintained example lives in
[`examples/tool-package`](https://github.com/gaia-framework/gaia-framework/tree/main/examples/tool-package).
It exports both tool and plugin factories, and `examples/backend-app-starter` consumes
the tool factory. Its tests verify the packed public entrypoint from a temporary
consumer. Built-in framework tools remain in backend-core.

See [How to Add a New Tool](../guides/add-new-tool.md) for schemas, trusted context,
approval policy and error handling.
