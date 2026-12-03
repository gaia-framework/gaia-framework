import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDeviceRuntimeCli, type DeviceRuntimeDefinition } from "./createDeviceRuntimeCli.js";

test("rejects missing and unsupported runtimes", async () => {
  await assert.rejects(
    () => createDeviceRuntimeCli({ argv: ["start"], runtimes: { pi: fakeRuntimeDefinition() } }),
    /Missing --runtime. Supported runtime: pi/,
  );

  await assert.rejects(
    () => createDeviceRuntimeCli({ argv: ["start", "--runtime", "lights"], runtimes: { pi: fakeRuntimeDefinition() } }),
    /Unsupported runtime: lights. Supported runtime: pi/,
  );
});

test("validate invokes runtime validation without reading credentials", async () => {
  const definition = fakeRuntimeDefinition();
  let validatedWith: any;
  definition.validate = async options => {
    validatedWith = options;
  };
  const stdout = new StringWriter();
  const env = { GAIA_LINUX_AGENT_CONFIG: "/tmp/linux-policy.json" };

  await createDeviceRuntimeCli({
    argv: ["validate", "--runtime", "linux", "--instance", "office-node", "--config", "/etc/gaia/linux-agent/office-node.json"],
    env,
    stdout,
    runtimes: { linux: definition },
  });

  assert.equal(validatedWith.runtime, "linux");
  assert.equal(validatedWith.instance, "office-node");
  assert.equal(validatedWith.configPath, "/etc/gaia/linux-agent/office-node.json");
  assert.equal(validatedWith.env, env);
  assert.match(stdout.value, /Validated linux\/office-node device runtime/);
});

test("enroll redeems a code and writes the runtime credential", async (t) => {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-device-runtime-cli-enroll-"));
  t.after(() => fs.rm(configDir, { recursive: true, force: true }));

  let redeemBody: any;
  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/api/v1/connected-devices/enrollments/redeem") {
      res.statusCode = 404;
      res.end();
      return;
    }

    readJson(req).then((body) => {
      assertStrictRedeemBody(body);
      redeemBody = body;
      res.statusCode = 201;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        deviceId: "device-1",
        keyPrefix: "gdk_12345678",
        deviceKey: "gdk_12345678_secret",
      }));
    }).catch((error) => {
      res.statusCode = 400;
      res.end(String(error));
    });
  });

  const backendApiUrl = await listen(server);
  t.after(() => server.close());

  const stdout = new StringWriter();
  await createDeviceRuntimeCli({
    argv: ["enroll", "--runtime", "pi", "--code", "ABCD-1234", "--backend", `${backendApiUrl}/api/v1`],
    env: { GAIA_ACTUATOR_CONFIG_DIR: configDir },
    stdout,
    runtimes: { pi: fakeRuntimeDefinition() },
  });

  assert.equal(redeemBody.code, "ABCD-1234");
  assert.equal(redeemBody.deviceKind, "raspberry_pi");
  assert.equal(redeemBody.deviceName, "Fake Pi");
  assert.equal("transport" in redeemBody, false);
  assert.match(stdout.value, /Enrolled pi\/default device runtime/);

  const credential = JSON.parse(await fs.readFile(path.join(configDir, "pi", "default.json"), "utf8"));
  assert.equal(credential.deviceId, "device-1");
  assert.equal(credential.deviceKey, "gdk_12345678_secret");
});

test("Generic MQTT enrollment matches the strict backend redemption contract", async (t) => {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-device-runtime-cli-generic-mqtt-"));
  t.after(() => fs.rm(configDir, { recursive: true, force: true }));

  let redeemBody: any;
  const server = http.createServer((req, res) => {
    readJson(req).then((body) => {
      assertStrictRedeemBody(body);
      redeemBody = body;
      res.statusCode = 201;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        deviceId: "22222222-2222-4222-8222-222222222222",
        keyPrefix: "gdk_mosquitto",
        deviceKey: "gdk_mosquitto_secret",
        mqtt: {
          provider: "mosquitto",
          brokerUrl: "mqtts://mqtt.example.com:8883",
          clientId: "gaia-device-22222222-2222-4222-8222-222222222222",
          username: "device-22222222-2222-4222-8222-222222222222",
          password: "broker-secret",
          topicRoot: "gaia/v1",
          protocolVersion: 5,
          authentication: { type: "username_password" },
        },
      }));
    }).catch((error) => {
      res.statusCode = 400;
      res.end(String(error));
    });
  });
  const backendApiUrl = await listen(server);
  t.after(() => server.close());

  await createDeviceRuntimeCli({
    argv: ["enroll", "--runtime", "pi", "--transport", "mqtt", "--code", "ABCD-1234", "--backend", `${backendApiUrl}/api/v1`],
    env: { GAIA_DEVICE_RUNTIME_CONFIG_DIR: configDir },
    runtimes: { pi: { ...fakeRuntimeDefinition(), supportedTransports: ["local_agent_websocket", "mqtt"] } },
  });

  assert.equal("transport" in redeemBody, false);
  const credential = JSON.parse(await fs.readFile(path.join(configDir, "pi", "default.json"), "utf8"));
  assert.equal(credential.transport, "mqtt");
  assert.equal(credential.mqtt.provider, "mosquitto");
});

test("Event Grid enrollment keeps the generated private key on the device", async (t) => {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-device-runtime-cli-event-grid-"));
  t.after(() => fs.rm(configDir, { recursive: true, force: true }));

  let redeemBody: any;
  const server = http.createServer((req, res) => {
    readJson(req).then((body) => {
      assertStrictRedeemBody(body);
      redeemBody = body;
      const proof = (body as any).mqttCertificateProof;
      res.statusCode = 201;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        deviceId: "11111111-1111-4111-8111-111111111111",
        keyPrefix: "gdk_eventgrid",
        deviceKey: "gdk_eventgrid_secret",
        mqtt: {
          provider: "azure_event_grid",
          brokerUrl: "mqtts://example.westus-1.ts.eventgrid.azure.net:8883",
          clientId: "gaia-device-11111111-1111-4111-8111-111111111111",
          topicRoot: "gaia/v1",
          protocolVersion: 5,
          authentication: {
            type: "x509_thumbprint",
            authenticationName: "11111111-1111-4111-8111-111111111111",
            thumbprintSha256: proof.thumbprintSha256,
            expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60_000).toISOString(),
            provisionedAt: new Date().toISOString(),
          },
        },
      }));
    }).catch((error) => {
      res.statusCode = 400;
      res.end(String(error));
    });
  });
  const backendApiUrl = await listen(server);
  t.after(() => server.close());

  await createDeviceRuntimeCli({
    argv: [
      "enroll",
      "--runtime",
      "pi",
      "--transport",
      "mqtt",
      "--code",
      "ABCD-1234",
      "--backend",
      `${backendApiUrl}/api/v1`,
    ],
    env: { GAIA_DEVICE_RUNTIME_CONFIG_DIR: configDir },
    runtimes: {
      pi: {
        ...fakeRuntimeDefinition(),
        supportedTransports: ["local_agent_websocket", "mqtt"],
      },
    },
  });

  assert.equal("transport" in redeemBody, false);
  assert.equal(redeemBody.mqttCertificateProof.signature.length > 32, true);
  assert.equal("privateKeyPem" in redeemBody.mqttCertificateProof, false);

  const credential = JSON.parse(await fs.readFile(path.join(configDir, "pi", "default.json"), "utf8"));
  assert.equal(credential.mqtt.provider, "azure_event_grid");
  assert.equal(
    credential.mqtt.authentication.thumbprintSha256,
    redeemBody.mqttCertificateProof.thumbprintSha256,
  );
  assert.match(credential.mqtt.authentication.certificatePem, /BEGIN CERTIFICATE/);
  assert.match(credential.mqtt.authentication.privateKeyPem, /BEGIN PRIVATE KEY/);
});

test("start loads credential and invokes the selected runtime", async (t) => {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-device-runtime-cli-start-"));
  t.after(() => fs.rm(configDir, { recursive: true, force: true }));
  await fs.writeFile(path.join(configDir, "pi.json"), JSON.stringify({
    backendApiUrl: "https://gaia.example.com/api/v1",
    deviceId: "device-1",
    keyPrefix: "gdk_12345678",
    deviceKey: "gdk_12345678_secret",
    runtime: "pi",
  }));

  const definition = fakeRuntimeDefinition();
  let startedWith: any;
  definition.start = async (options) => {
    startedWith = options;
    return { stop() {} };
  };

  await createDeviceRuntimeCli({
    argv: ["start", "--runtime", "pi", "--backend-ws", "wss://gaia.example.com/local-agent", "--root-dir", "/tmp/root"],
    env: { GAIA_ACTUATOR_CONFIG_DIR: configDir },
    runtimes: { pi: definition },
  });

  assert.equal(startedWith.backendApiUrl, "https://gaia.example.com/api/v1");
  assert.equal(startedWith.backendWsUrl, "wss://gaia.example.com/local-agent");
  assert.equal(startedWith.deviceKey, "gdk_12345678_secret");
  assert.equal(startedWith.deviceId, "device-1");
  assert.equal(startedWith.rootDir, "/tmp/root");
  assert.equal(startedWith.configDir, configDir);
  assert.equal(startedWith.env.GAIA_ACTUATOR_CONFIG_DIR, configDir);
});

test("rotate updates the stored credential without printing the raw key", async (t) => {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-device-runtime-cli-rotate-"));
  t.after(() => fs.rm(configDir, { recursive: true, force: true }));
  await fs.writeFile(path.join(configDir, "pi.json"), JSON.stringify({
    backendApiUrl: "http://127.0.0.1:1/api/v1",
    deviceId: "device-1",
    keyPrefix: "gdk_old12345",
    deviceKey: "gdk_old12345_secret",
    runtime: "pi",
  }));

  let authorizationHeader: string | undefined;
  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/api/v1/connected-devices/credentials/rotate") {
      res.statusCode = 404;
      res.end();
      return;
    }

    authorizationHeader = req.headers.authorization;
    req.resume();
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        deviceId: "device-1",
        keyPrefix: "gdk_new12345",
        deviceKey: "gdk_new12345_secret",
        credential: { keyPrefix: "gdk_new12345" },
      }));
    });
  });
  const backendApiUrl = await listen(server);
  t.after(() => server.close());

  await fs.writeFile(path.join(configDir, "pi.json"), JSON.stringify({
    backendApiUrl: `${backendApiUrl}/api/v1`,
    deviceId: "device-1",
    keyPrefix: "gdk_old12345",
    deviceKey: "gdk_old12345_secret",
    runtime: "pi",
  }));

  const stdout = new StringWriter();
  await createDeviceRuntimeCli({
    argv: ["rotate", "--runtime", "pi"],
    env: { GAIA_DEVICE_RUNTIME_CONFIG_DIR: configDir },
    stdout,
    runtimes: { pi: fakeRuntimeDefinition() },
  });

  assert.equal(authorizationHeader, "Bearer gdk_old12345_secret");
  assert.match(stdout.value, /Rotated pi\/default device credential/);
  assert.match(stdout.value, /Key prefix: gdk_new12345/);
  assert.doesNotMatch(stdout.value, /gdk_new12345_secret/);

  const credential = JSON.parse(await fs.readFile(path.join(configDir, "pi", "default.json"), "utf8"));
  assert.equal(credential.keyPrefix, "gdk_new12345");
  assert.equal(credential.deviceKey, "gdk_new12345_secret");
});

test("credentials import stores a UI-issued key without printing the raw key", async (t) => {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-device-runtime-cli-import-"));
  t.after(() => fs.rm(configDir, { recursive: true, force: true }));
  const stdout = new StringWriter();

  await createDeviceRuntimeCli({
    argv: [
      "credentials",
      "import",
      "--runtime",
      "pi",
      "--backend",
      "https://gaia.example.com/api/v1",
      "--device-id",
      "device-1",
    ],
    env: {
      GAIA_DEVICE_RUNTIME_CONFIG_DIR: configDir,
      GAIA_DEVICE_KEY: "gdk_import1_secret",
    },
    stdout,
    runtimes: { pi: fakeRuntimeDefinition() },
  });

  assert.match(stdout.value, /Imported pi\/default device credential/);
  assert.match(stdout.value, /Key prefix: gdk_import1/);
  assert.doesNotMatch(stdout.value, /gdk_import1_secret/);

  const credential = JSON.parse(await fs.readFile(path.join(configDir, "pi", "default.json"), "utf8"));
  assert.equal(credential.backendApiUrl, "https://gaia.example.com/api/v1");
  assert.equal(credential.deviceId, "device-1");
  assert.equal(credential.keyPrefix, "gdk_import1");
  assert.equal(credential.deviceKey, "gdk_import1_secret");
});

test("start uses development auth fallback only when credential cannot be loaded", async (t) => {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-device-runtime-cli-dev-fallback-"));
  t.after(() => fs.rm(configDir, { recursive: true, force: true }));

  const definition = fakeRuntimeDefinition();
  let fallbackWith: any;
  definition.startWithDevelopmentAuth = async (options, credentialError) => {
    fallbackWith = { options, credentialError };
    return { stop() {} };
  };
  const stderr = new StringWriter();

  await createDeviceRuntimeCli({
    argv: ["start", "--runtime", "pi", "--instance", "lab-pi", "--backend", "https://gaia.example.com/api/v1"],
    env: {
      GAIA_DEVICE_RUNTIME_CONFIG_DIR: configDir,
      LOCAL_AGENT_API_ACCESS_TOKEN: "dev-token",
    },
    stderr,
    runtimes: { pi: definition },
  });

  assert.equal(fallbackWith.options.backendApiUrl, "https://gaia.example.com/api/v1");
  assert.equal(fallbackWith.options.apiAccessKey, "dev-token");
  assert.equal(fallbackWith.options.instance, "lab-pi");
  assert.equal(fallbackWith.options.configDir, configDir);
  assert.equal(fallbackWith.options.env.GAIA_DEVICE_RUNTIME_CONFIG_DIR, configDir);
  assert.match(String(fallbackWith.credentialError), /ENOENT|no such file/i);
  assert.match(stderr.value, /starting pi\/lab-pi device runtime with development auth fallback/);
});

test("start does not use development auth fallback when enrolled runtime start fails", async (t) => {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-device-runtime-cli-start-fails-"));
  t.after(() => fs.rm(configDir, { recursive: true, force: true }));
  await fs.writeFile(path.join(configDir, "pi.json"), JSON.stringify({
    backendApiUrl: "https://gaia.example.com/api/v1",
    deviceId: "device-1",
    keyPrefix: "gdk_12345678",
    deviceKey: "gdk_12345678_secret",
    runtime: "pi",
  }));

  const definition = fakeRuntimeDefinition();
  let fallbackCalled = false;
  definition.start = async () => {
    throw new Error("runtime start failed");
  };
  definition.startWithDevelopmentAuth = async () => {
    fallbackCalled = true;
    return { stop() {} };
  };

  await assert.rejects(
    () => createDeviceRuntimeCli({
      argv: ["start", "--runtime", "pi", "--backend", "https://gaia.example.com/api/v1"],
      env: {
        GAIA_DEVICE_RUNTIME_CONFIG_DIR: configDir,
        LOCAL_AGENT_API_ACCESS_TOKEN: "dev-token",
      },
      runtimes: { pi: definition },
    }),
    /runtime start failed/,
  );
  assert.equal(fallbackCalled, false);
});

function fakeRuntimeDefinition(): DeviceRuntimeDefinition {
  return {
    displayName: "Fake Pi",
    defaultDeviceKind: "raspberry_pi",
    defaultDeviceName: "Fake Pi",
    defaultLabel: "Fake Pi device runtime",
    async start() {
      return { stop() {} };
    },
  };
}

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Unexpected test server address");
  }

  return `http://127.0.0.1:${address.port}`;
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
  }
  return body ? JSON.parse(body) : {};
}

function assertStrictRedeemBody(body: unknown): asserts body is Record<string, any> {
  assert.equal(typeof body, "object");
  assert.notEqual(body, null);
  const allowedKeys = new Set([
    "client",
    "code",
    "deviceKind",
    "deviceName",
    "mqttCertificateProof",
    "platform",
  ]);
  const unknownKeys = Object.keys(body as Record<string, unknown>).filter(key => !allowedKeys.has(key));
  assert.deepEqual(unknownKeys, []);
}

class StringWriter {
  value = "";

  write(chunk: string | Uint8Array): boolean {
    this.value += chunk.toString();
    return true;
  }
}
