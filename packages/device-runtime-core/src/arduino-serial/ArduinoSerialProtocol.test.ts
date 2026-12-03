import assert from "node:assert/strict";
import test from "node:test";
import {
  ARDUINO_SERIAL_MAX_LINE_BYTES,
  parseArduinoLine,
  sanitizeSerialError,
} from "./ArduinoSerialProtocol.js";

test("parseArduinoLine normalizes hello descriptors", () => {
  const parsed = parseArduinoLine(JSON.stringify({
    type: "hello",
    device: "arduino_uno_r4_wifi",
    actions: [{
      action: "led_set_state",
      label: "Set LED",
      kind: "actuator",
      parameters: [{ name: "on", label: "On", type: "boolean", required: true }],
    }],
    events: [{
      event: "button.pressed",
      label: "Button pressed",
      delivery: { mode: "durable_event", maximumAgeMs: 300_000 },
    }],
  }));

  assert.ok("type" in parsed && parsed.type === "hello");
  assert.equal(parsed.type, "hello");
  assert.equal(parsed.actions[0]?.capability, "led");
  assert.equal(parsed.actions[0]?.parameters?.[0]?.name, "on");
  assert.deepEqual(parsed.events?.[0]?.delivery, {
    mode: "durable_event",
    maximumAgeMs: 300_000,
  });
});

test("parseArduinoLine rejects malformed reliable event delivery", () => {
  assert.throws(() => parseArduinoLine(JSON.stringify({
    type: "hello",
    device: "arduino_uno_r4_wifi",
    actions: [{ action: "arduino_ping", label: "Ping", kind: "sensor" }],
    events: [{
      event: "button.pressed",
      label: "Button pressed",
      delivery: { mode: "durable_event" },
    }],
  })), /bounded maximumAgeMs/);
});

test("parseArduinoLine rejects oversized lines", () => {
  assert.throws(
    () => parseArduinoLine("x".repeat(ARDUINO_SERIAL_MAX_LINE_BYTES + 1)),
    /maximum size/,
  );
});

test("sanitizeSerialError redacts device keys", () => {
  assert.equal(
    sanitizeSerialError("bad gdk_public_secret"),
    "bad gdk_[redacted]",
  );
});
