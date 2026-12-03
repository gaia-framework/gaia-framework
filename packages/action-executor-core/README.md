# @gaia-framework/action-executor-core

Reusable machine-side action dispatch, filesystem/shell helpers, device action
descriptors and display adapters. It is shared by Workspace Executor and Local Agent
runtimes; it does not own backend authentication, models, Run persistence or transport.

## Use

Register the actions your host permits, then dispatch a correlated request with a
host-owned environment and response callback:

```ts
import { ActionExecutorCore, getOperatingSystem } from "@gaia-framework/action-executor-core";

const core = new ActionExecutorCore();
core.registerAction("get_operating_system", getOperatingSystem);

await core.handleMessage(
  { id: "example-1", action: "get_operating_system" },
  { env: { rootDir: process.cwd() }, sendResp: response => console.log(response) },
);
```

Public contracts include `ActionRequest`, `ActionResponse`, `ActionContext`,
`ActionEnvironment` and action/capability descriptors. `registerCapability` groups
handlers and UI metadata. Registering an action does not make it an LLM tool; the
backend or runtime adapter owns that mapping and authorization.

## Host responsibilities

- Supply allowed roots and read/write/shell/GUI permissions appropriate to the host.
  Keep one environment across commands if `cd` should affect subsequent actions.
- File helpers validate lexical and canonical paths, including symlink escapes.
  Allowing shell execution still gives programs the operating system's authority;
  use a sandbox for isolation rather than treating path checks as shell containment.
- Shell work has command/time/output limits, process-tree termination and optional
  cancellation. Its environment is sanitized; arbitrary inherited credentials and
  the host's PATH are not forwarded.
- GUI support depends on Windows, X11 or Wayland tooling and an active display.
  Headless contexts return unsupported-action failures rather than supplying a desktop.
- Own authentication, routing, resource lifecycle and optional artifact publication.
  The dispatcher reports unknown actions and handler failures as correlated responses.

## Development

From the repository root with Node 24:

```sh
yarn workspace @gaia-framework/action-executor-core build
yarn workspace @gaia-framework/action-executor-core test
```

Tests cover dispatch, descriptors, paths, permissions, shell controls and display
selection. Hardware/display-dependent checks may be unavailable on a headless host.
Published entrypoints expose compiled code and declarations from `dist`; consume
the public package export rather than importing its source files.

See [Workspace Executor](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/workspace-executor/README.md) and
[Local Agent](https://github.com/gaia-framework/gaia-framework/blob/develop/packages/local-agent/README.md) for complete transport-owning hosts.
