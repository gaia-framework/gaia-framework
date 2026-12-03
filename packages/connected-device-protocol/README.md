# @gaia-framework/connected-device-protocol

Transport-neutral TypeScript contracts and validation for GAIA connected-device
control messages, MQTT topic layout, command/event/artifact metadata and realtime
media control. Backend, Local Agent and device adapters share these definitions.

This package does not connect to a broker, enroll a device, execute commands or
stream media. Transport, authentication, persistence and hardware belong to its hosts.
Protocol validation checks message shape; it does not establish device authority.

## Use

```ts
import { buildConnectedDeviceMqttTopics } from "@gaia-framework/connected-device-protocol";

const topics = buildConnectedDeviceMqttTopics(
  "gaia",
  "123e4567-e89b-42d3-a456-426614174000",
);
console.log(topics.downCommands);
```

Use `encodeControlMessage` / `decodeControlMessage` for validated control envelopes
and the topic helpers rather than assembling topic strings independently. Device IDs
must be UUIDs. Feature negotiation and media lease/start/stop messages support
capability-compatible connections; callers still enforce ownership and lease expiry.

## Development

From the monorepo root with Node 24:

```sh
yarn workspace @gaia-framework/connected-device-protocol build
yarn workspace @gaia-framework/connected-device-protocol test
```

Consumers import the compiled public entrypoint and declaration files in `dist`.
The package has no runtime broker/client dependency. Tests cover protocol and topic
validation without real device credentials or network connections.

See [device runtimes](https://github.com/gaia-framework/gaia-framework/blob/develop/docs/docs/using-gaia/device-runtimes.mdx) and
[Local Agent](https://github.com/gaia-framework/gaia-framework/blob/develop/packages/local-agent/README.md) for complete hosts.
