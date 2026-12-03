import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  getDeviceRuntimeCredentialPath,
  readDeviceRuntimeCredential,
  validateDeviceRuntimeIdentifier,
  writeDeviceRuntimeCredential,
} from "./credentialStore.js";

test("validates runtime and instance names for credential paths", () => {
  assert.equal(validateDeviceRuntimeIdentifier("pi"), "pi");
  assert.throws(() => validateDeviceRuntimeIdentifier("lights bridge/garage"), /filename-safe/);
});

test("writes and reads device runtime credentials", async (t) => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "gaia-device-store-"));
  t.after(() => fs.rmSync(configDir, { recursive: true, force: true }));

  const filePath = writeDeviceRuntimeCredential({
    backendApiUrl: "https://gaia.example.com/api/v1",
    deviceId: "device-1",
    keyPrefix: "gdk_abcd1234",
    deviceKey: "gdk_abcd1234_secret",
    runtime: "pi",
    instance: "default",
    transport: "local_agent_websocket",
  }, configDir);

  assert.equal(filePath, getDeviceRuntimeCredentialPath("pi", configDir));
  assert.deepEqual(readDeviceRuntimeCredential("pi", configDir), {
    backendApiUrl: "https://gaia.example.com/api/v1",
    deviceId: "device-1",
    keyPrefix: "gdk_abcd1234",
    deviceKey: "gdk_abcd1234_secret",
    runtime: "pi",
    instance: "default",
    transport: "local_agent_websocket",
  });
});

test("rejects invalid stored credentials", async (t) => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "gaia-device-store-invalid-"));
  t.after(() => fs.rmSync(configDir, { recursive: true, force: true }));

  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "pi.json"), JSON.stringify({ runtime: "pi" }));

  assert.throws(
    () => readDeviceRuntimeCredential("pi", configDir),
    /Legacy GAIA device runtime credential for runtime pi is invalid/,
  );
});

test("identifies the runtime instance when a stored credential is invalid", async (t) => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "gaia-device-store-invalid-instance-"));
  t.after(() => fs.rmSync(configDir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(configDir, "linux"), { recursive: true });
  fs.writeFileSync(path.join(configDir, "linux", "kali-pi.json"), JSON.stringify({
    runtime: "linux",
    instance: "another-instance",
  }));

  assert.throws(
    () => readDeviceRuntimeCredential("linux", configDir, "kali-pi"),
    /credential for linux\/kali-pi is invalid/,
  );
});

test("rejects malformed nested MQTT authentication without throwing an implementation error", async (t) => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "gaia-device-store-invalid-mqtt-"));
  t.after(() => fs.rmSync(configDir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(configDir, "pi"), { recursive: true });
  fs.writeFileSync(path.join(configDir, "pi", "event-grid.json"), JSON.stringify({
    backendApiUrl: "https://gaia.example.com/api/v1",
    deviceId: "device-1",
    keyPrefix: "gdk_abcd1234",
    deviceKey: "gdk_abcd1234_secret",
    runtime: "pi",
    instance: "event-grid",
    transport: "mqtt",
    mqtt: {
      provider: "azure_event_grid",
      protocolVersion: 5,
      brokerUrl: "mqtts://broker.example.com:8883",
      clientId: "device-1",
      topicRoot: "gaia/v1",
    },
  }));

  assert.throws(
    () => readDeviceRuntimeCredential("pi", configDir, "event-grid"),
    /credential for pi\/event-grid is invalid/,
  );
});

test("migrates a valid legacy runtime credential once to the default instance", async (t) => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "gaia-device-store-legacy-"));
  t.after(() => fs.rmSync(configDir, { recursive: true, force: true }));
  const legacyPath = path.join(configDir, "pi.json");
  fs.writeFileSync(legacyPath, JSON.stringify({
    backendApiUrl: "https://gaia.example.com/api/v1",
    deviceId: "device-1",
    keyPrefix: "gdk_abcd1234",
    deviceKey: "gdk_abcd1234_secret",
    runtime: "pi",
  }));

  const credential = readDeviceRuntimeCredential("pi", configDir);
  assert.equal(credential.instance, "default");
  assert.equal(fs.existsSync(legacyPath), false);
  assert.equal(fs.existsSync(getDeviceRuntimeCredentialPath("pi", configDir)), true);
});
