# GAIA Embedded Wi-Fi Starter

This starter shows the standalone embedded-device path:

```text
GAIA backend
  -> embedded HTTP sessions/check-ins
    -> UNO R4 WiFi or ESP32 firmware
```

After upload, the board no longer needs a PC or Pi for data. It only needs power and Wi-Fi. GAIA sees it as its own `Embedded HTTP` connected device.

Use this when you want a small Wi-Fi controller to expose explicit firmware-defined actions such as `led_set_state`.

## What This Starter Is

- A minimal embedded Wi-Fi firmware project workflow.
- A way to generate UNO R4 WiFi or ESP32 projects from GAIA templates.
- A provisioning flow that writes local `gaia_config.h`.

## What This Starter Is Not

- It is not a Node local-agent runtime.
- It is not the Pi gateway/hot-plug component pattern.
- It does not commit device keys, Wi-Fi credentials, or generated configs.

## Build The Starter

From the monorepo root:

```powershell
yarn install
yarn workspace @gaia-framework/embedded-wifi-starter build
```

## Start GAIA First

Before creating a pairing code or provisioning firmware, start or connect to a running GAIA backend and UI. The UI creates the pairing code, and the backend URL you pass to provisioning must be reachable from the board over Wi-Fi.

## Generate Firmware

List available targets:

```powershell
yarn workspace @gaia-framework/embedded-wifi-starter device:firmware:targets
```

Generate a UNO R4 WiFi project:

```powershell
yarn workspace @gaia-framework/embedded-wifi-starter device:firmware:init `
  --target uno-r4-wifi `
  --name demo-uno-wifi `
  --out .\firmware\demo-uno-wifi
```

Or generate an ESP32 project:

```powershell
yarn workspace @gaia-framework/embedded-wifi-starter device:firmware:init `
  --target esp32 `
  --name demo-esp32-wifi `
  --out .\firmware\demo-esp32-wifi
```

The `--out` path is relative to this starter workspace when using `yarn workspace`, so the UNO command creates:

```text
examples/embedded-wifi-starter/firmware/demo-uno-wifi/demo-uno-wifi.ino
```

## Create An Enrollment Code

In GAIA, open Connected Devices and create an enrollment code for a standalone embedded device.

Good metadata defaults:

```text
Label: Demo UNO WiFi
Device kind: arduino
Device runtime: arduino-uno-r4-wifi
Device name: Demo UNO WiFi
```

For ESP32, use:

```text
Label: Demo ESP32
Device kind: esp32
Device runtime: esp32
Device name: Demo ESP32
```

The exact label/name are yours. The important part is that the provision command redeems the pairing code and writes the device credential into the firmware project.

## Provision The Firmware

For local LAN testing, your backend must listen on a LAN-reachable address, for example:

```powershell
$env:HOST="0.0.0.0"
yarn start
```

Then provision the UNO project:

```powershell
yarn workspace @gaia-framework/embedded-wifi-starter device:provision:embedded-wifi `
  --target uno-r4-wifi `
  --project .\firmware\demo-uno-wifi `
  --backend http://YOUR_PC_LAN_IP:3001/api/v1 `
  --code YOUR-CODE `
  --ssid "YOUR_WIFI_NAME" `
  --password "YOUR_WIFI_PASSWORD" `
  --allow-insecure-http
```

Provision the ESP32 project the same way, changing the target and project:

```powershell
yarn workspace @gaia-framework/embedded-wifi-starter device:provision:embedded-wifi `
  --target esp32 `
  --project .\firmware\demo-esp32-wifi `
  --backend http://YOUR_PC_LAN_IP:3001/api/v1 `
  --code YOUR-CODE `
  --ssid "YOUR_WIFI_NAME" `
  --password "YOUR_WIFI_PASSWORD" `
  --allow-insecure-http
```

Production firmware should use HTTPS and omit `--allow-insecure-http`.

## Upload In Arduino IDE

1. Install ArduinoJson from Library Manager.
2. For UNO R4 WiFi, install/select the Arduino UNO R4 WiFi board support.
3. For ESP32, install/select the ESP32 board support and select your exact board.
4. Open the generated `.ino`:
   - `firmware/demo-uno-wifi/demo-uno-wifi.ino`
   - `firmware/demo-esp32-wifi/demo-esp32-wifi.ino`
5. Upload the sketch.
6. Open Serial Monitor at `115200 baud` only for diagnostics.

## Manual Test

1. Power the board by USB, wall adapter, or battery.
2. Confirm GAIA shows the device online with `Embedded HTTP` and `Wi-Fi`.
3. In Connected Devices, invoke `led_set_state` with:

```json
{ "on": true }
```

4. Confirm the built-in LED turns on.
5. Invoke it again with:

```json
{ "on": false }
```

6. Confirm the LED turns off.
7. Unplug or power off the board. It should go offline after the backend liveness grace period.

## Git Policy

Generated firmware projects are ignored by this starter. If you create real lab firmware from the template, commit only the files you intentionally own and never commit:

- `gaia_config.h`
- Wi-Fi passwords
- device keys
- serial logs
- build output

Keep `gaia_config.example.h` as a placeholder reference.

## Next Steps

- Use `examples/gateway-component-starter` when a parent runtime owns a hidden USB coprocessor.
- Use `examples/custom-device-action-starter` to learn custom action descriptors and event emission.
- Use `gaia-framework-app` as the advanced workbench reference for Pi, camera, motion, media, and rules.
