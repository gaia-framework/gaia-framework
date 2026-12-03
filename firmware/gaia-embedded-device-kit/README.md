# GAIA Embedded Device Kit

Reusable firmware protocol helpers and examples for GAIA embedded HTTP devices.

This library is for microcontrollers such as Arduino UNO R4 WiFi and ESP32. It is not a Node package. App repositories should create local firmware projects from the templates exposed by `@gaia-framework/device-runtime-cli`, then customize those projects for their hardware.

## Targets

- `UnoR4WifiLed`: Arduino UNO R4 WiFi using `WiFiS3`.
- `Esp32Led`: ESP32 using `WiFiClientSecure` / `HTTPClient`.
- `UnoR4SerialBridge`: Arduino UNO R4 WiFi JSON-lines serial firmware for host-bridge and Pi-hidden Arduino runtimes.
- `LibraryCompileCheck`: a small compiler smoke that includes and touches the shared C++ helpers.

## Runtime Shapes

The firmware kit supports two firmware-side roles:

- Serial bridge firmware for a USB-attached microcontroller. This is used when a Node runtime owns GAIA connectivity and the Arduino speaks JSON-lines over USB serial. It covers both an Arduino enrolled as its own bridged device and an Arduino hidden behind a Pi as a coprocessor.
- Embedded HTTP firmware for a standalone Wi-Fi board. This is used when the board checks in to GAIA directly through the embedded HTTP command queue.

For direct Wi-Fi devices, this kit and the Framework backend own the HTTP protocol. For USB serial, the [official Pi and Arduino Node runtimes](https://github.com/gaia-framework/gaia-device-runtimes) connect the board to GAIA. See [device runtime architectures](../../docs/docs/using-gaia/device-runtimes.mdx) to select the appropriate enrollment and transport.

Embedded HTTP examples speak the same GAIA embedded protocol:

- create an embedded session;
- check in over HTTP(S);
- receive leased commands;
- execute registered firmware actions;
- return command results and emitted events.

`GaiaEmbeddedDevice` owns the repeated command-plane mechanics: session payloads, check-in payloads, command result posting, event flushing, polling cadence, bounded JSON documents, and safe diagnostics. Board examples provide a small `GaiaHttpTransport` adapter for their Wi-Fi/TLS/HTTP stack. User sketches should only register physical actions and emit physical events.

Generated projects created by `@gaia-framework/device-runtime-cli` are self-contained: the CLI copies these `src/*.h` and `src/*.cpp` files into the generated sketch under `src/gaia/`. That keeps app repositories free to customize hardware behavior without editing the framework library or requiring a global local Arduino library install.

Generated `gaia_config.h` files contain device credentials and Wi-Fi secrets. They must never be committed.

## CI compile check

GitHub Actions compiles the UNO R4 and ESP32 examples and generated CLI templates, including the UNO R4 serial bridge, and `LibraryCompileCheck` with `arduino-cli`, ArduinoJson, the UNO R4 WiFi board core, and the ESP32 Arduino board core. CI copies `gaia_config.example.h` to `gaia_config.h` with placeholder values only; generated real credentials still belong in local ignored firmware projects.

## How App Repos Use This Kit

Install the CLI in your application’s Node 24 project. Generate a sketch with the target name for your board:

```sh
yarn add --dev --exact @gaia-framework/device-runtime-cli
yarn gaia-device-runtime init embedded --target uno-r4-wifi --name workbench-uno --out ./firmware/workbench-uno
```

Create an embedded Wi-Fi pairing code from **Connected Devices → Enroll Device**. Supply the code, network name and network password through `GAIA_EMBEDDED_WIFI_ENROLLMENT_CODE`, `GAIA_EMBEDDED_WIFI_SSID` and `GAIA_EMBEDDED_WIFI_PASSWORD` in your private environment. Provision the generated sketch with the API address your board can reach:

```sh
yarn gaia-device-runtime provision embedded-wifi --target uno-r4-wifi --project ./firmware/workbench-uno --backend https://gaia.example.com/api/v1
```

Follow [provisioning](extras/docs/provisioning.md) to compile and flash the board and [the protocol guide](extras/docs/protocol.md) for the check-in format.

For USB serial bridge firmware, generate a serial target instead:

```bash
yarn gaia-device-runtime init embedded --target uno-r4-serial --name workbench-uno-serial --out ./firmware/workbench-uno-serial
```

The initialized project receives a local copy of this kit under `src/gaia`. The copied files are part of that firmware project's reproducible source. The generated `gaia_config.h` is the only secret-bearing file and should stay ignored.

Use this folder directly when developing the framework kit itself or validating first-party targets. Use generated projects when building a concrete lab device.
