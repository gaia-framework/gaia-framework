# GAIA Connected Device Starter

This starter connects one USB serial Arduino as a GAIA device using the shared runtime packages.

The example covers serial enrollment, action dispatch and events. For Pi hardware integration or application-specific automation, use the device-runtime guides and a separate application repository.

## What This Demonstrates

```text
GAIA backend
  -> local-agent WebSocket
    -> this Node runtime
      -> USB serial
        -> Arduino UNO R4 serial firmware
```

The Arduino appears in GAIA as a bridged standalone device. The Node runtime owns enrollment, the WebSocket, action forwarding, and event forwarding. The Arduino firmware only speaks GAIA JSON-lines over USB serial.

## Prerequisites

- Node.js 24 and the repository's Yarn version.
- A running GAIA backend.
- Access to GAIA UI to create a connected-device pairing code.
- Arduino IDE or Arduino CLI.
- Arduino UNO R4 WiFi with ArduinoJson installed in Arduino IDE.

Start or connect to GAIA before enrolling the runtime. The UI creates the pairing code, and the backend must be reachable from the host running this starter.

## 1. Build The Starter

From the monorepo root:

```powershell
yarn install
yarn workspace @gaia-framework/connected-device-starter build
```

## 2. Generate The Serial Firmware

From the monorepo root:

```powershell
yarn workspace @gaia-framework/connected-device-starter device:firmware:init `
  --target uno-r4-serial `
  --name demo-uno-serial `
  --out .\firmware\demo-uno-serial
```

This creates:

```text
examples/connected-device-starter/firmware/demo-uno-serial/demo-uno-serial.ino
```

Serial firmware does not use `gaia_config.h`; it has no Wi-Fi credentials or device key. It only speaks JSON-lines over USB serial.

## 3. Upload The Firmware

In Arduino IDE:

1. Open `examples/connected-device-starter/firmware/demo-uno-serial/demo-uno-serial.ino`.
2. Select the Arduino UNO R4 WiFi board.
3. Select the board port, such as `COM3`.
4. Install `ArduinoJson` from Library Manager if needed.
5. Upload the sketch.
6. Close Serial Monitor before starting the Node runtime.

Only one process can own the serial port at a time.

## 4. Enroll The Device Runtime

Create a connected-device pairing code in GAIA.

Good metadata defaults:

```text
Label: Demo Arduino Controller
Device kind: arduino_serial_controller
Device runtime: serial-arduino
Device name: Demo Arduino Controller
```

If `serial-arduino` is not listed in the Device Runtime catalog, choose `Custom local-agent runtime...` and enter:

```text
serial-arduino
```

Then redeem it from the monorepo root:

```powershell
yarn workspace @gaia-framework/connected-device-starter device:enroll `
  --code YOUR-CODE `
  --backend https://YOUR_BACKEND/api/v1
```

For local LAN testing, use the backend URL your machine can reach, for example:

```powershell
yarn workspace @gaia-framework/connected-device-starter device:enroll `
  --code YOUR-CODE `
  --backend http://192.168.1.3:3001/api/v1
```

The enrollment command stores a local device credential. Do not commit local credentials or `.env` files.

## 5. Start The Runtime

Set the serial port and start:

```powershell
$env:GAIA_ARDUINO_SERIAL_PORT="COM3"
$env:GAIA_ARDUINO_SERIAL_BAUD="115200"
yarn workspace @gaia-framework/connected-device-starter start:serial-arduino
```

Linux or macOS examples:

```bash
GAIA_ARDUINO_SERIAL_PORT=/dev/ttyACM0 yarn workspace @gaia-framework/connected-device-starter start:serial-arduino
GAIA_ARDUINO_SERIAL_PORT=/dev/ttyUSB0 yarn workspace @gaia-framework/connected-device-starter start:serial-arduino
```

## 6. Verify In GAIA

In Connected Devices, confirm:

- `Demo Arduino Controller` appears online.
- It shows bridged USB serial metadata.
- Available actions include `Ping` and `Set built-in LED`.
- Invoking `led_set_state` with `{ "on": true }` turns the built-in LED on.
- Invoking `led_set_state` with `{ "on": false }` turns it off.

## Useful Commands

List firmware targets:

```powershell
yarn workspace @gaia-framework/connected-device-starter device:firmware:targets
```

Rotate the stored device credential:

```powershell
yarn workspace @gaia-framework/connected-device-starter device:rotate
```

Import an existing device key:

```powershell
$env:GAIA_DEVICE_KEY="gdk_xxxx_secret"
yarn workspace @gaia-framework/connected-device-starter device:credentials `
  --backend https://YOUR_BACKEND/api/v1 `
  --device-id YOUR_DEVICE_ID
```

## Next Steps

- For Pi-owned USB coprocessors, use `GatewayComponentManager` from `@gaia-framework/device-runtime-core`.
- For standalone Wi-Fi microcontrollers, generate `uno-r4-wifi` or `esp32` firmware and provision it with `device:provision:embedded-wifi`.
- For a full workbench with Pi motion, camera, media, and rules, use the external `gaia-framework-app` repo as the advanced reference.
