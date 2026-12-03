import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { initEmbeddedProject } from "./initEmbedded.js";

test("initEmbeddedProject copies an ESP32 firmware project", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "gaia-embedded-init-"));
  try {
    const output = await initEmbeddedProject({
      target: "esp32",
      name: "garage controller",
      out: path.join(root, "esp32-device"),
    });

    const sketch = await readFile(path.join(output, "garage-controller.ino"), "utf8");
    assert.match(sketch, /WiFiClientSecure/);
    await stat(path.join(output, "src", "gaia", "GaiaEmbeddedDevice.h"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const [name, expected] of [
  [' --- garage_controller.v2 --- ', 'garage_controller.v2'],
  ['---', 'gaia-device'],
  ['garage---controller', 'garage---controller'],
]) {
  test(`initEmbeddedProject retains the sanitized sketch name ${expected}`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "gaia-name-check-"));
    try {
      await initEmbeddedProject({ target: "esp32", name, out: root });
      const sketch = await readFile(path.join(root, `${expected}.ino`), "utf8");
      assert.match(sketch, /WiFiClientSecure/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("initEmbeddedProject names the sketch after the output folder by default", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "gaia-embedded-init-"));
  try {
    const output = await initEmbeddedProject({
      target: "uno-r4-wifi",
      out: path.join(root, "workbench-uno"),
    });

    const sketch = await readFile(path.join(output, "workbench-uno.ino"), "utf8");
    assert.match(sketch, /WiFiS3/);
    assert.match(sketch, /src\/gaia\/GaiaEmbeddedDevice.h/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("initEmbeddedProject copies a UNO R4 serial bridge firmware project", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "gaia-embedded-init-"));
  try {
    const output = await initEmbeddedProject({
      target: "uno-r4-serial",
      name: "workbench uno serial",
      out: path.join(root, "uno-serial-device"),
    });

    const sketch = await readFile(path.join(output, "workbench-uno-serial.ino"), "utf8");
    assert.match(sketch, /Serial\.begin/);
    assert.match(sketch, /arduino_ping/);
    assert.match(sketch, /led_set_state/);
    assert.match(sketch, /\\"name\\":\\"on\\"/);
    await assert.rejects(() => stat(path.join(output, "src", "gaia", "GaiaEmbeddedDevice.h")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
