# @gaia-framework/device-runtime-cli

Command-line tools for GAIA device firmware projects.

This package is the bridge between framework-owned firmware templates and app-owned firmware sketches. It copies supported target templates into an app repo, then provisions embedded Wi-Fi projects with GAIA device keys and Wi-Fi settings.

For backend registration, host installation and tool integration, start with
[Connected devices in your application](https://docs.gaiaframework.com/docs/using-gaia/connected-devices-in-your-app).

## Installation

In your consumer project, use Node.js 24 and Yarn 4:

```bash
yarn add --dev --exact @gaia-framework/device-runtime-cli
```

Commit `package.json` and `yarn.lock`. Other developers and CI can install the same version with
`yarn install --immutable`.

## Commands

List first-party embedded targets:

```bash
yarn gaia-device-runtime list-targets
```

Create a local embedded firmware project:

```bash
yarn gaia-device-runtime init embedded \
  --target uno-r4-wifi \
  --name workbench-uno \
  --out ./out/firmware/workbench-uno
```

Create a local USB serial bridge firmware project:

```bash
yarn gaia-device-runtime init embedded \
  --target uno-r4-serial \
  --name workbench-uno-serial \
  --out ./out/firmware/workbench-uno-serial
```

Provision the generated firmware project:

```bash
yarn gaia-device-runtime provision embedded-wifi \
  --target uno-r4-wifi \
  --project ./out/firmware/workbench-uno \
  --backend https://your-gaia-api.example.com/api/v1 \
  --code YOUR_PAIRING_CODE \
  --ssid "YOUR_WIFI_NAME" \
  --password "YOUR_WIFI_PASSWORD"
```

For local LAN bench testing only, `http://` backends require an explicit opt-in:

```bash
yarn gaia-device-runtime provision embedded-wifi \
  --target uno-r4-wifi \
  --project ./out/firmware/workbench-uno \
  --backend http://192.168.1.3:3001/api/v1 \
  --code YOUR_PAIRING_CODE \
  --ssid "YOUR_WIFI_NAME" \
  --password "YOUR_WIFI_PASSWORD" \
  --allow-insecure-http
```

## Generated Project Shape

`init embedded` creates a self-contained Arduino sketch directory. Embedded Wi-Fi targets include a copied `src/gaia` firmware kit:

```text
out/firmware/workbench-uno/
  workbench-uno.ino
  gaia_config.example.h
  src/
    gaia/
      GaiaEmbeddedDevice.h
      GaiaEmbeddedDevice.cpp
      GaiaEmbeddedProtocol.h
      GaiaEmbeddedProtocol.cpp
      ...
```

The `.ino` file is renamed to match the project folder because Arduino IDE and Arduino CLI require that shape.

The `src/gaia` files come from the framework's `firmware/gaia-embedded-device-kit`, bundled in the
installed CLI package. They make the generated project compile without editing `node_modules` or
installing a global Arduino library. Keep the generated SDK and unchanged starter sketches out of
the consumer repository; the exact CLI dependency and lockfile identify their source.

Keep custom sketches, placeholder configuration and assembly commands as app-owned source. Apply
them to a fresh generated project before compiling. Do not keep the only copy of custom code in
ignored output. Initialization can replace copied SDK files and the sketch, so preserve custom
source and private configuration before regenerating. Compile and validate the assembled project
before flashing; package installation and generation do not change firmware already on a board.

Serial bridge targets do not need `gaia_config.h` or `src/gaia`; they speak JSON-lines over USB to a Node runtime. Open the generated `.ino` directly in Arduino IDE and upload it before running the host bridge or Pi-hidden Arduino runtime.

## Secrets And Git

`provision embedded-wifi` writes:

```text
out/firmware/workbench-uno/gaia_config.h
```

That file contains the redeemed device key and Wi-Fi credentials. Do not commit it. Ignore the
generated output and private configuration in the consumer repository:

```gitignore
/out/
**/gaia_config.h
```

Keep a private backup before deleting generated output. Commit a placeholder configuration only
when documenting app-specific settings; the CLI already supplies the default example. Prefer the
supported `GAIA_EMBEDDED_WIFI_ENROLLMENT_CODE`, `GAIA_EMBEDDED_WIFI_SSID` and
`GAIA_EMBEDDED_WIFI_PASSWORD` environment variables when interactive commands would leave secrets
in shell history. Clear those values after provisioning and do not commit them in environment files.

## Where This Fits

This CLI is used for firmware project generation and embedded Wi-Fi provisioning. It does not start a host runtime.

For the official USB-attached Arduino runtime, install
`@gaia-framework/device-runtime-host` on the host machine, enroll it, then start its `gaia-device`
executable. In a POSIX shell, for example:

```bash
GAIA_ARDUINO_SERIAL_PORT=/dev/ttyACM0 yarn gaia-device start --runtime arduino
```

For a Pi-hidden Arduino coprocessor, the app runtime should use the same serial core behind the Pi runtime:

```bash
GAIA_PI_ARDUINO_ENABLED=true GAIA_PI_ARDUINO_REQUIRED=false GAIA_PI_ARDUINO_SERIAL_PORT=/dev/ttyACM0 yarn gaia-device start --runtime pi
```

Windows PowerShell uses `$env:GAIA_ARDUINO_SERIAL_PORT = "COM3"` before the start command instead of
the POSIX inline assignment. Match the serial path to the attached board.

Consumers needing a custom runtime set can write a thin launcher with
`createDeviceRuntimeCli` from `@gaia-framework/local-agent/device-runtime-cli`. That API is distinct
from this firmware CLI package. See [Device Runtimes](https://docs.gaiaframework.com/docs/using-gaia/device-runtimes)
for host installation, enrollment and custom launcher examples.

## Ownership Boundary

GAIA owns:

- session and check-in payload shapes;
- command/result/event JSON contracts;
- descriptor helpers;
- polling/backoff mechanics;
- bounded queues and safe diagnostics;
- generated project scaffolding.

The app or lab owner owns:

- which target to generate;
- concrete pins and physical hardware handlers;
- Wi-Fi credentials and local provisioning;
- local firmware project customizations.

## Targets

First-party targets:

- `uno-r4-wifi`
- `uno-r4-serial`
- `esp32`

Use `list-targets` to inspect the targets supported by the installed version. Custom hardware can
use the firmware kit's backend protocol; adding a new scaffold target to this CLI requires a
framework change. App-selected Node runtime registries belong to the separate host launcher API.
