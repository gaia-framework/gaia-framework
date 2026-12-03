# @gaia-framework/device-runtime-core

Reusable device adapters for GAIA local-agent hosts: Arduino JSON-lines serial
clients/transports, capability registration, gateway component management and a
serial host-bridge runtime. The host app supplies device-specific behavior and lifecycle;
the backend retains enrollment, authorization, tool coordination and durable state.

## Package boundaries

- The public root exports Arduino protocol/client contracts, fake transports,
  gateway management and host-bridge primitives.
- `@gaia-framework/device-runtime-core/node-serial` provides the concrete Node serial
  adapter. `serialport` is an optional peer needed when using that adapter; protocol
  and fake-transport consumers do not need physical serial hardware.
- `action-executor-core` and `local-agent` are framework peers supplied by the host.
  Firmware generation/provisioning belongs to `device-runtime-cli`, not this package.

The runnable consumers are
[connected-device-starter](https://github.com/gaia-framework/gaia-framework/blob/develop/examples/connected-device-starter/README.md) and
[gateway-component-starter](https://github.com/gaia-framework/gaia-framework/blob/develop/examples/gateway-component-starter/README.md).
They show enrollment and startup with application-owned serial ports and runtime
metadata. Use `FakeSerialTransport` for deterministic protocol tests; it is not a
hardware simulator or a substitute for uploading and checking real firmware.

## Development

From the monorepo root with Node 24:

```sh
yarn workspace @gaia-framework/action-executor-core build
yarn workspace @gaia-framework/local-agent build
yarn workspace @gaia-framework/device-runtime-core build
yarn workspace @gaia-framework/device-runtime-core test
```

Build output and declarations are exported from `dist`; use the declared public
entrypoints rather than private source paths. Own serial-port acquisition and closure,
credential storage and runtime shutdown in the host. Keep device keys and Wi-Fi
configuration out of source control.

See [device runtime guide](https://github.com/gaia-framework/gaia-framework/blob/develop/docs/docs/using-gaia/device-runtimes.mdx) and
[firmware CLI](https://github.com/gaia-framework/gaia-framework/blob/develop/packages/device-runtime-cli/README.md).
