import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { provisionEmbeddedWifi } from "./provisionEmbeddedWifi.js";

test("provisionEmbeddedWifi redeems enrollment and writes config", async () => {
  const originalFetch = globalThis.fetch;
  const root = await mkdtemp(path.join(os.tmpdir(), "gaia-embedded-provision-"));
  try {
    let requestBody: unknown;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      assert.equal(input, "http://192.168.1.3:3001/api/v1/connected-devices/enrollments/redeem");
      requestBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ deviceId: "device-1", deviceKey: "gdk_public_secret" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const output = await provisionEmbeddedWifi({
      target: "uno-r4-wifi",
      backend: " http://192.168.1.3:3001/api/v1//// ",
      code: "ABCD-1234",
      ssid: "Lab WiFi",
      password: "secret",
      project: root,
      allowInsecureHttp: true,
    });

    const config = await readFile(output, "utf8");
    assert.match(config, /GAIA_API_URL "http:\/\/192\.168\.1\.3:3001\/api\/v1"/);
    assert.match(config, /GAIA_ALLOW_INSECURE_HTTP 1/);
    assert.deepEqual(requestBody, {
      code: "ABCD-1234",
      deviceName: "Arduino UNO R4 WiFi",
      deviceKind: "arduino_uno_r4_wifi",
      platform: "arduino",
      client: { kind: "embedded-http", version: "0.1.0" },
    });
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test("provisionEmbeddedWifi rejects insecure HTTP unless explicitly allowed", async () => {
  await assert.rejects(
    () => provisionEmbeddedWifi({
      target: "esp32",
      backend: "http://192.168.1.3:3001",
      code: "ABCD-1234",
      ssid: "Lab WiFi",
      password: "secret",
      project: ".",
    }),
    /insecure HTTP/,
  );
});

test("provisionEmbeddedWifi escapes generated C string values", async () => {
  const originalFetch = globalThis.fetch;
  const root = await mkdtemp(path.join(os.tmpdir(), "gaia-embedded-provision-"));
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      deviceId: "device-1",
      deviceKey: "gdk_public_secret\tline",
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;

    const output = await provisionEmbeddedWifi({
      target: "esp32",
      backend: "https://gaia.example.test/api/v1",
      code: "ABCD-1234",
      ssid: "Lab\tWiFi",
      password: "line1\nline2\"\\",
      project: root,
    });

    const config = await readFile(output, "utf8");
    assert.ok(config.includes('#define GAIA_DEVICE_KEY "gdk_public_secret\\tline"'));
    assert.ok(config.includes('#define GAIA_WIFI_SSID "Lab\\tWiFi"'));
    assert.ok(config.includes(String.raw`#define GAIA_WIFI_PASSWORD "line1\nline2\"\\"`));
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});
