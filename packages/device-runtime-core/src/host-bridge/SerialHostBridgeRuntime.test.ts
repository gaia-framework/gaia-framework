import assert from "node:assert/strict";
import test from "node:test";
import type { ActionExecutorCore } from "@gaia-framework/action-executor-core";
import type { DeviceEventInput, LocalAgentService, StartLocalAgentServiceOptions } from "@gaia-framework/local-agent";
import { FakeSerialTransport } from "../arduino-serial/FakeSerialTransport.js";
import { startSerialHostBridgeRuntime } from "./SerialHostBridgeRuntime.js";

test("startSerialHostBridgeRuntime registers firmware actions and forwards results", async () => {
  let capturedCore: ActionExecutorCore | undefined;
  const { transport, writes } = createBridgeTransport();
  const responses: unknown[] = [];
  const service = await startSerialHostBridgeRuntime({
    backendApiUrl: "http://localhost:3001/api/v1",
    deviceKind: "arduino_serial_controller",
    deviceName: "Workbench Arduino Controller",
    transport,
    commandTimeoutMs: 100,
    connectTimeoutMs: 100,
    startService: async (options: StartLocalAgentServiceOptions): Promise<LocalAgentService> => {
      capturedCore = options.core;
      assert.equal(options.identityMode, "bridged");
      assert.equal(options.transport, "usb_serial_bridge");
      assert.equal(options.physicalLink, "usb-serial");
      assert.deepEqual(options.supportedActions, ["arduino_ping", "led_set_state"]);
      return createFakeLocalAgentService();
    },
  });

  assert.ok(capturedCore);
  await capturedCore.handleMessage({
    id: "action-1",
    action: "led_set_state",
    payload: { on: true },
  }, {
    env: {},
    sendResp: response => responses.push(response),
  });

  assert.deepEqual(responses, [{
    id: "action-1",
    action: "led_set_state",
    success: true,
    payload: { on: true },
  }]);
  assert.ok(writes.some(line => line.includes("\"action\":\"led_set_state\"")));

  service.stop();
  assert.equal(transport.closed, true);
});

test("startSerialHostBridgeRuntime forwards firmware events to local-agent service", async () => {
  const { transport } = createBridgeTransport();
  const events: DeviceEventInput[] = [];
  await startSerialHostBridgeRuntime({
    backendApiUrl: "http://localhost:3001/api/v1",
    deviceKind: "arduino_serial_controller",
    transport,
    commandTimeoutMs: 100,
    connectTimeoutMs: 100,
    startService: async (): Promise<LocalAgentService> => createFakeLocalAgentService(events),
  });

  transport.emitLine({ event: "button.pressed", payload: { button: "A" }, severity: "info" });

  assert.deepEqual(events, [{ event: "button.pressed", payload: { button: "A" }, severity: "info" }]);
});

function createBridgeTransport(): { transport: FakeSerialTransport; writes: string[] } {
  const transport = new FakeSerialTransport(line => {
    const message = JSON.parse(line);
    if (message.type === "hello") {
      transport.emitLine({
        type: "hello",
        device: "arduino_uno_r4_wifi",
        name: "Smoke Arduino Controller",
        firmwareVersion: "test",
        actions: [
          {
            action: "arduino_ping",
            capability: "arduino",
            capabilityLabel: "Arduino",
            label: "Ping",
            kind: "sensor",
          },
          {
            action: "led_set_state",
            capability: "led",
            capabilityLabel: "LED",
            label: "Set built-in LED",
            kind: "actuator",
            parameters: [{ name: "on", label: "On", type: "boolean", required: true }],
          },
        ],
        events: [{ event: "button.pressed", capability: "button", capabilityLabel: "Button", label: "Button pressed" }],
      });
      return;
    }
    transport.emitLine({ id: message.id, success: true, payload: { on: Boolean(message.payload?.on) } });
  });
  return { transport, writes: transport.writes };
}

function createFakeLocalAgentService(events: DeviceEventInput[] = []): LocalAgentService {
  return {
    emitDeviceEvent(event) {
      events.push(event);
      return true;
    },
    emitDeviceEventTracked(event) {
      events.push(event);
      return { sourceEventId: "event-1", queued: true, acknowledgment: Promise.resolve("accepted") };
    },
    artifacts: {
      publish: async () => ({ mediaId: "media-1", contentType: "application/octet-stream", size: 1 }),
    },
    refreshCapabilities() {
      return true;
    },
    stop() {
      return undefined;
    },
  };
}
