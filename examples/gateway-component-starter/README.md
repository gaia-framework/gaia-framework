# GAIA Gateway Component Starter

This starter shows the gateway/subdevice shape:

```text
GAIA backend
  -> local-agent WebSocket
    -> Demo Gateway Controller
      -> USB serial
        -> Arduino UNO serial firmware
```

GAIA sees one parent device: `Demo Gateway Controller`. The Arduino appears as a component under that parent device, not as a separate top-level device. When the Arduino is unplugged, the gateway stays online and Arduino-backed actions become unavailable.

## What This Starter Is

- A minimal hot-swappable component runtime.
- A direct example of `GatewayComponentManager`.
- A safe pattern for parent runtimes that own USB serial coprocessors.

## What This Starter Is Not

- It is not Raspberry Pi-specific.
- It is not standalone embedded Wi-Fi.
- It does not include camera, motion, GPIO, media, or workbench automation.

## Build The Starter

From the monorepo root:

```powershell
yarn install
yarn workspace @gaia-framework/gateway-component-starter build
```

## Start GAIA First

Before enrolling the gateway runtime, start or connect to a running GAIA backend and UI. The UI creates the pairing code, and the backend must be reachable from the host running this starter.

## Generate And Upload Serial Firmware

Generate the serial firmware project:

```powershell
yarn workspace @gaia-framework/gateway-component-starter device:firmware:init `
  --target uno-r4-serial `
  --name demo-gateway-uno-serial `
  --out .\firmware\demo-gateway-uno-serial
```

Open this file in Arduino IDE:

```text
examples/gateway-component-starter/firmware/demo-gateway-uno-serial/demo-gateway-uno-serial.ino
```

Upload it to the UNO R4 WiFi. Close Serial Monitor before starting the Node runtime because the serial port is exclusive.

## Enroll The Gateway Runtime

Create an enrollment code in GAIA.

Good metadata defaults:

```text
Label: Demo Gateway
Device kind: demo_gateway_controller
Device runtime: gateway
Device name: Demo Gateway Controller
```

If `gateway` is not listed in the Device Runtime catalog, choose `Custom local-agent runtime...` and enter:

```text
gateway
```

Redeem the code:

```powershell
yarn workspace @gaia-framework/gateway-component-starter device:enroll `
  --code YOUR-CODE `
  --backend https://YOUR_BACKEND/api/v1
```

For local LAN testing, use your LAN backend:

```powershell
yarn workspace @gaia-framework/gateway-component-starter device:enroll `
  --code YOUR-CODE `
  --backend http://YOUR_PC_LAN_IP:3001/api/v1
```

## Start With Arduino Unplugged

```powershell
$env:GAIA_GATEWAY_ARDUINO_SERIAL_PORT="COM3"
$env:GAIA_GATEWAY_ARDUINO_REQUIRED="false"
$env:GAIA_GATEWAY_ARDUINO_RECONNECT_ENABLED="true"
yarn workspace @gaia-framework/gateway-component-starter start:gateway
```

Linux/macOS examples:

```bash
GAIA_GATEWAY_ARDUINO_SERIAL_PORT=/dev/ttyACM0 \
GAIA_GATEWAY_ARDUINO_REQUIRED=false \
GAIA_GATEWAY_ARDUINO_RECONNECT_ENABLED=true \
yarn workspace @gaia-framework/gateway-component-starter start:gateway
```

Expected result:

- `Demo Gateway Controller` appears online.
- `Demo Arduino USB` appears as an offline component.
- Arduino actions are unavailable until the component handshakes.

## Hot-Plug Test

1. Start the gateway runtime with the Arduino unplugged.
2. Plug the Arduino into the host.
3. Confirm the component becomes online.
4. Confirm `arduino_led_set_state` appears/enables.
5. Invoke:

```json
{ "on": true }
```

6. Confirm the built-in LED turns on.
7. Invoke:

```json
{ "on": false }
```

8. Unplug the Arduino.
9. Confirm the parent gateway remains online and the component/action becomes unavailable.

## Environment Variables

| Variable | Purpose | Default |
| --- | --- | --- |
| `GAIA_GATEWAY_ARDUINO_SERIAL_PORT` | Serial port such as `COM3` or `/dev/ttyACM0` | required |
| `GAIA_GATEWAY_ARDUINO_SERIAL_BAUD` | Serial baud rate | `115200` |
| `GAIA_GATEWAY_ARDUINO_REQUIRED` | Fail startup if component is absent | `false` |
| `GAIA_GATEWAY_ARDUINO_RECONNECT_ENABLED` | Keep trying to reconnect | `true` |
| `GAIA_GATEWAY_ARDUINO_RECONNECT_INTERVAL_MS` | Reconnect interval | `5000` |
| `GAIA_GATEWAY_ARDUINO_HEALTH_CHECK_INTERVAL_MS` | Health ping interval | `5000` |
| `GAIA_GATEWAY_ARDUINO_COMMAND_TIMEOUT_MS` | Serial command timeout | `5000` |
| `GAIA_GATEWAY_ARDUINO_CONNECT_TIMEOUT_MS` | Serial handshake timeout | `5000` |

## How To Extend

Keep gateway policy in your runtime:

- component ID and label;
- serial port/env names;
- allowed firmware actions;
- mapping firmware action names to parent-device action names.

Keep generic mechanics in GAIA:

- reconnect loop;
- component status events;
- action availability;
- capability refresh;
- defensive offline failures.

## Related Examples

- Use `examples/connected-device-starter` when the Arduino should be its own top-level GAIA device.
- Use `examples/embedded-wifi-starter` when the board should talk directly to GAIA over Wi-Fi.
- Use `examples/custom-device-action-starter` to learn descriptors and custom action/event handlers without hardware.
