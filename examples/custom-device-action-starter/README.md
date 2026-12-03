# GAIA Custom Device Action Starter

This starter shows how to expose custom GAIA device actions and events from a Node local-agent runtime:

```text
GAIA backend
  -> local-agent WebSocket
    -> custom Node runtime
      -> your handlers
```

It does not require Arduino, GPIO, sensors, or wiring. The handlers are simulated so you can learn the GAIA action/event contract first, then replace the bodies with real lab hardware later.

## What This Starter Demonstrates

- Action descriptors that render friendly controls in React and WinUI.
- A read-style sensor action: `sensor_read_temperature`.
- A write-style actuator action: `relay_set_state`.
- Device event emission through `button.pressed`.
- How to keep physical behavior in app code while GAIA owns the local-agent transport.

## Build The Starter

From the monorepo root:

```powershell
yarn install
yarn workspace @gaia-framework/custom-device-action-starter build
```

## Start GAIA First

Before enrolling the runtime, start or connect to a running GAIA backend and UI. The UI creates the pairing code, and the backend must be reachable from the machine running this starter.

## Enroll The Runtime

Create an enrollment code in GAIA.

Good metadata defaults:

```text
Label: Demo Custom Controller
Device kind: demo_custom_controller
Device runtime: custom-device
Device name: Demo Custom Controller
```

If `custom-device` is not listed in the Device Runtime catalog, choose `Custom local-agent runtime...` and enter:

```text
custom-device
```

Redeem the code:

```powershell
yarn workspace @gaia-framework/custom-device-action-starter device:enroll `
  --code YOUR-CODE `
  --backend https://YOUR_BACKEND/api/v1
```

For local LAN testing:

```powershell
yarn workspace @gaia-framework/custom-device-action-starter device:enroll `
  --code YOUR-CODE `
  --backend http://YOUR_PC_LAN_IP:3001/api/v1
```

## Start The Runtime

```powershell
yarn workspace @gaia-framework/custom-device-action-starter start:custom-device
```

The runtime stores its device credential with the same `gaia-device` credential flow used by other local-agent runtimes.

## Manual Test

In GAIA Connected Devices, confirm `Demo Custom Controller` appears online.

Invoke `relay_set_state`:

```json
{ "on": true }
```

Expected result:

```json
{ "on": true }
```

Invoke `sensor_read_temperature` with an empty payload:

```json
{}
```

Expected result:

```json
{ "temperatureC": 22.4, "source": "simulated" }
```

Invoke `demo_emit_button_pressed`:

```json
{ "button": "A" }
```

Expected result:

- the action succeeds;
- the device emits a `button.pressed` event;
- the event appears in the Connected Devices events view.

## Extending The Starter

Replace the simulated handler bodies with your real hardware integration:

- relay board write;
- sensor read;
- motor command;
- button interrupt queue;
- camera trigger;
- lab instrument command.

Keep these stable:

- action names;
- descriptor parameter names;
- payload validation;
- bounded/sanitized errors;
- explicit event names.

That lets GAIA rules, command history, and chat invoke tools continue to work while the physical implementation changes.

## Related Examples

- Use `examples/connected-device-starter` for a USB serial Arduino as its own GAIA device.
- Use `examples/gateway-component-starter` for a hidden USB coprocessor behind a parent runtime.
- Use `examples/embedded-wifi-starter` for UNO R4 WiFi or ESP32 firmware that talks directly to GAIA.
