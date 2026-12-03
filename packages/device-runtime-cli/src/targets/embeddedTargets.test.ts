import assert from "node:assert/strict";
import test from "node:test";
import {
  EMBEDDED_TARGET_ESP32,
  EMBEDDED_TARGET_UNO_R4_SERIAL,
  EMBEDDED_TARGET_UNO_R4_WIFI,
  embeddedTargets,
  getEmbeddedTarget,
} from "./embeddedTargets.js";

test("embedded target registry includes first-party targets", () => {
  assert.deepEqual(
    embeddedTargets.map(target => target.id),
    [EMBEDDED_TARGET_UNO_R4_WIFI, EMBEDDED_TARGET_UNO_R4_SERIAL, EMBEDDED_TARGET_ESP32],
  );
  assert.equal(getEmbeddedTarget("esp32").deviceKind, "esp32");
  assert.equal(getEmbeddedTarget("uno-r4-serial").clientKind, "serial-json-lines");
});

test("getEmbeddedTarget reports unknown targets without assuming Wi-Fi", () => {
  assert.throws(
    () => getEmbeddedTarget("missing-serial-target"),
    /Unknown embedded target: missing-serial-target/,
  );
});
