import assert from "node:assert/strict";
import test from "node:test";
import { ArduinoSerialClient } from "./ArduinoSerialClient.js";
import { FakeSerialTransport } from "./FakeSerialTransport.js";

test("ArduinoSerialClient handshakes and forwards commands", async () => {
  const transport = new FakeSerialTransport(line => {
    const message = JSON.parse(line);
    if (message.type === "hello") {
      transport.emitLine({
        type: "hello",
        device: "arduino_uno_r4_wifi",
        actions: [
          {
            action: "led_set_state",
            capability: "led",
            capabilityLabel: "LED",
            label: "Set LED",
            kind: "actuator",
            parameters: [{ name: "on", label: "On", type: "boolean", required: true }],
          },
        ],
        events: [],
      });
      return;
    }
    transport.emitLine({
      id: message.id,
      success: true,
      payload: { on: message.payload?.on },
    });
  });
  const client = new ArduinoSerialClient({ transport, commandTimeoutMs: 100, connectTimeoutMs: 100 });

  const hello = await client.connect();
  assert.equal(hello.device, "arduino_uno_r4_wifi");
  assert.equal(hello.actions[0]?.action, "led_set_state");

  const result = await client.sendCommand("led_set_state", { on: true });
  assert.deepEqual(result, { on: true });
});

test("ArduinoSerialClient emits firmware events as device events", async () => {
  const transport = new FakeSerialTransport(line => {
    const message = JSON.parse(line);
    if (message.type === "hello") {
      transport.emitLine({
        type: "hello",
        device: "arduino_uno_r4_wifi",
        actions: [{ action: "arduino_ping", capability: "arduino", capabilityLabel: "Arduino", label: "Ping", kind: "sensor" }],
      });
    }
  });
  const client = new ArduinoSerialClient({ transport, commandTimeoutMs: 100, connectTimeoutMs: 100 });
  const events: unknown[] = [];
  client.onDeviceEvent(event => events.push(event));

  await client.connect();
  transport.emitLine({ event: "button.pressed", payload: { button: "A" }, severity: "info" });

  assert.deepEqual(events, [{ event: "button.pressed", payload: { button: "A" }, severity: "info" }]);
});
