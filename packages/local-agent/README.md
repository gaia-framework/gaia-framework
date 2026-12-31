# @gaia-framework/local-agent

Reusable connected-device runtime for actions on a user's actual machine. It hosts
the machine-side actuator while backend-core owns the model, tool authorization and
coordination. It is distinct from the isolated, backend-provisioned Workspace Executor.

## Public entrypoints

For GAIA Code hosts, `configureCode` manages an individual repository.
`configureCodeFolder` previews eligible checkouts by default. Show the
preview, pass its `previewHash` as `expectedPreview` with `apply: true`
after approval and set `revoke: true` for a folder-specific removal.
See the [folder grant guide](../../apps/local-agent/docs/code-folders.md).

| Export | Purpose |
| --- | --- |
| Package root | Runtime startup/session verification, action registration, device events, command journals, artifact delivery, MQTT/WebSocket transports and media coordination. |
| `/device-runtime-cli` | Enrollment, credential import/rotation and startup commands composed by host applications. |
| `/linux-runtime` | Linux-specific runtime setup and lifecycle helpers. |

`startLocalAgent` accepts a session/device identity, reachable backend URLs,
authentication, allowed roots, permissions and optional custom action core or
transport. It returns a runtime with `stop()`, lifecycle callbacks, capability refresh
and device-event emission. The caller owns runtime shutdown and persistent journal
directories. Never grant unrestricted roots or shell/GUI authority by accident.

For a runnable host, use [apps/local-agent](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/local-agent/README.md).
For app-owned custom behavior, use
[custom-device-action-starter](https://github.com/gaia-framework/gaia-framework/blob/develop/examples/custom-device-action-starter/README.md).
Arduino/gateway adapters are in [device-runtime-core](https://github.com/gaia-framework/gaia-framework/blob/develop/packages/device-runtime-core/README.md).
This library does not replace the backend or automatically start a global daemon when
imported. Importing it is not sufficient to enroll or authorize a device.

## Transport and artifacts

The runtime supports configured WebSocket and MQTT connected-device sessions with
reconnection, command/event delivery and optional persistent journals. Application
configuration selects the transport and identity; a broker connection alone does not
establish GAIA authorization. Realtime media is a separate media plane; control
messages and leases do not carry continuous camera/audio bytes as ordinary tool output.

File/shell permissions and GUI backend detection come from `action-executor-core`.
Artifact delivery uses explicit publication and backend Media contracts. Store keys,
certificates, session credentials and journals in private application-owned locations.

## Development

From the monorepo root with Node 24:

```sh
yarn workspace @gaia-framework/action-executor-core build
yarn workspace @gaia-framework/local-agent build
yarn workspace @gaia-framework/local-agent test
```

The local-agent build also builds `connected-device-protocol`. Tests cover runtime,
transports, command/event handling, artifacts and service/CLI adapters. GUI, broker,
certificate enrollment and physical-device journeys require their respective opt-in
acceptance environments; unit coverage does not certify hardware behavior.

See [Local Agent guide](https://github.com/gaia-framework/gaia-framework/blob/develop/docs/docs/using-gaia/local-agent.mdx) and
[device runtime guide](https://github.com/gaia-framework/gaia-framework/blob/develop/docs/docs/using-gaia/device-runtimes.mdx).
