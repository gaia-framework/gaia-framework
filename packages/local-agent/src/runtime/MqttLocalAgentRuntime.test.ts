import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ActionExecutorCore, type ActionResponse } from "@gaia-framework/action-executor-core";
import {
  canonicalizeRealtimeMediaStart,
  type JsonObject,
  type RealtimeMediaStartControlMessage,
} from "@gaia-framework/connected-device-protocol";
import type {
  ConnectedDeviceRuntimeTransport,
  ConnectedDeviceTransportSession,
} from "../transport/ConnectedDeviceRuntimeTransport.js";
import { startLocalAgent } from "./LocalAgentRuntime.js";

process.env.GAIA_DISPLAY_BACKEND ??= "headless";

async function waitUntil(assertion: () => boolean, timeoutMs = 2_000): Promise<void> {
  const startedAt = Date.now();
  while (!assertion()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error("Timed out waiting for assertion");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function createActivationServer() {
  let activations = 0;
  const server = http.createServer((request, response) => {
    if (request.method === "POST" && request.url === "/api/v1/connected-devices/credentials/activate-mqtt") {
      activations += 1;
      response.statusCode = 204;
      response.end();
      return;
    }
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Unexpected activation server address");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/api/v1`,
    get activations() { return activations; },
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

function createFakeMqttTransport() {
  const registeredHandlers: Array<(payload: JsonObject) => void | Promise<void>> = [];
  const connectivityHandlers: Array<(connected: boolean) => void> = [];
  const commandHandlers: Array<(command: Parameters<ConnectedDeviceTransportSession["commands"]["onCommand"]>[0] extends (command: infer T) => unknown ? T : never) => void | Promise<void>> = [];
  const realtimeMediaStartHandlers: Array<(message: RealtimeMediaStartControlMessage) => void | Promise<void>> = [];
  const receipts: string[] = [];
  const results: ActionResponse[] = [];
  let helloCount = 0;
  let heartbeatCount = 0;
  const session: ConnectedDeviceTransportSession = {
    kind: "mqtt",
    lifecycle: {
      sendHello: async () => { helloCount += 1; },
      sendHeartbeat: async () => { heartbeatCount += 1; },
      sendCapabilitySnapshot: async () => {},
      onRegistered: handler => void registeredHandlers.push(handler),
      onCapabilityAcknowledgment: () => {},
      onProtocolError: () => {},
      onConnectivityChanged: handler => void connectivityHandlers.push(handler),
    },
    events: {
      send: async () => true,
      onAcknowledgment: () => {},
    },
    commands: {
      onCommand: handler => void commandHandlers.push(handler),
      onCancellation: () => {},
      sendCancellationAcknowledgment: async () => {},
      sendReceipt: async commandId => { receipts.push(commandId); },
      sendResult: async response => { results.push(response); },
    },
    artifacts: {
      sendControl: async () => {},
      sendChunk: async () => {},
      onControl: () => {},
    },
    realtimeMedia: {
      onStart: handler => void realtimeMediaStartHandlers.push(handler),
      onLease: () => {},
      onStop: () => {},
      sendStartAcknowledgment: async () => {},
      sendState: async () => {},
      sendStopAcknowledgment: async () => {},
    },
    onClose: () => {},
    close: async () => {},
  };
  const transport: ConnectedDeviceRuntimeTransport = {
    kind: "mqtt",
    connect: async () => session,
  };
  return {
    transport,
    get helloCount() { return helloCount; },
    get heartbeatCount() { return heartbeatCount; },
    registered: async (payload: JsonObject) => {
      for (const handler of registeredHandlers) await handler(payload);
    },
    connectivityChanged: (connected: boolean) => connectivityHandlers.forEach(handler => handler(connected)),
    command: async (command: Parameters<(typeof commandHandlers)[number]>[0]) => {
      await Promise.all(commandHandlers.map(handler => handler(command)));
    },
    realtimeMediaStart: async (message: RealtimeMediaStartControlMessage) => {
      await Promise.all(realtimeMediaStartHandlers.map(handler => handler(message)));
    },
    receipts,
    results,
  };
}

test("retries MQTT hello until GAIA registers the session and re-registers after reconnect", async () => {
  const activationServer = await createActivationServer();
  const fake = createFakeMqttTransport();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-mqtt-runtime-"));
  let registrations = 0;
  const runtime = await startLocalAgent({
    sessionId: "mqtt-runtime-session",
    backendApiUrl: activationServer.baseUrl,
    deviceKey: "management-credential",
    deviceId: "11111111-1111-4111-8111-111111111111",
    rootDir,
    transport: "mqtt",
    runtimeTransport: fake.transport,
    commandJournal: { storageDirectory: path.join(rootDir, "commands") },
    heartbeatIntervalMs: 10,
    onDeviceRegistered: () => { registrations += 1; },
    logger: { info() {}, warn() {}, error() {} },
  });

  try {
    assert.equal(fake.helloCount, 1);
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(fake.heartbeatCount, 0);
    await waitUntil(() => fake.helloCount >= 2);

    const acceptance = {
      kind: "registered",
      deviceId: "11111111-1111-4111-8111-111111111111",
      eventAcknowledgments: true,
      features: ["device_event_ack", "command_cancellation_ack", "artifact_transfer_v1"],
    } satisfies JsonObject;
    await fake.registered(acceptance);
    await waitUntil(() => fake.heartbeatCount > 0);
    const helloCountAfterRegistration = fake.helloCount;
    await new Promise(resolve => setTimeout(resolve, 1_100));
    assert.equal(fake.helloCount, helloCountAfterRegistration);
    assert.equal(activationServer.activations, 1);
    assert.equal(registrations, 1);

    await fake.registered(acceptance);
    assert.equal(activationServer.activations, 1);
    assert.equal(registrations, 1);

    fake.connectivityChanged(false);
    fake.connectivityChanged(true);
    await waitUntil(() => fake.helloCount > helloCountAfterRegistration);
    await fake.registered(acceptance);
    assert.equal(activationServer.activations, 1);
    assert.equal(registrations, 1);
  } finally {
    runtime.stop();
    await activationServer.close();
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});

test("keeps an authorized realtime publisher alive across a transient MQTT disconnect", async () => {
  const activationServer = await createActivationServer();
  const fake = createFakeMqttTransport();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-mqtt-runtime-"));
  let starts = 0;
  let stops = 0;
  let resolveClosed!: (result: { state: "stopped" }) => void;
  const closed = new Promise<{ state: "stopped" }>(resolve => { resolveClosed = resolve; });
  const leaseExpiresAt = new Date(Date.now() + 10_000).toISOString();
  const startPayload = {
    sessionId: "44444444-4444-4444-8444-444444444444",
    revision: 1,
    sourceId: "camera-main",
    profileId: "video-720p15",
    leaseExpiresAt,
    grant: {
      mode: "whip" as const,
      endpoint: "https://media.example.test/whip",
      bearerToken: "test-grant",
      expiresAt: leaseExpiresAt,
    },
  };
  const runtime = await startLocalAgent({
    sessionId: "mqtt-media-session",
    backendApiUrl: activationServer.baseUrl,
    deviceKey: "management-credential",
    deviceId: "44444444-4444-4444-8444-444444444444",
    rootDir,
    transport: "mqtt",
    runtimeTransport: fake.transport,
    commandJournal: { storageDirectory: path.join(rootDir, "commands") },
    realtimeMedia: {
      journalStorageDirectory: path.join(rootDir, "realtime-media"),
      sources: [{
        descriptor: {
          sourceId: "camera-main",
          kinds: ["video"],
          publisherModes: ["whip"],
          profiles: [{ id: "video-720p15", kind: "video", codec: "h264", width: 1280, height: 720, framesPerSecond: 15 }],
        },
        start: async () => {
          starts += 1;
          return {
            closed,
            stop: async () => {
              stops += 1;
              resolveClosed({ state: "stopped" });
            },
          };
        },
      }],
    },
    logger: { info() {}, warn() {}, error() {} },
  });

  try {
    await fake.realtimeMediaStart({
      type: "realtime_media_start",
      messageId: "55555555-5555-4555-8555-555555555555",
      sentAt: new Date().toISOString(),
      expiresAt: leaseExpiresAt,
      payload: {
        ...startPayload,
        controlHash: createHash("sha256").update(canonicalizeRealtimeMediaStart(startPayload)).digest("hex"),
      },
    });
    assert.equal(starts, 1);

    fake.connectivityChanged(false);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(stops, 0);
  } finally {
    runtime.stop();
    await waitUntil(() => stops === 1);
    await activationServer.close();
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});

test("rejects MQTT startup without a durable per-instance command journal", async () => {
  const fake = createFakeMqttTransport();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-mqtt-runtime-"));
  try {
    await assert.rejects(
      startLocalAgent({
        sessionId: "mqtt-missing-journal",
        backendApiUrl: "http://127.0.0.1:1/api/v1",
        deviceKey: "management-credential",
        deviceId: "33333333-3333-4333-8333-333333333333",
        rootDir,
        transport: "mqtt",
        runtimeTransport: fake.transport,
        logger: { info() {}, warn() {}, error() {} },
      }),
      /requires a durable per-instance command journal/,
    );
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});

test("coalesces a live duplicate command onto one execution instead of reporting an unknown outcome", async () => {
  const activationServer = await createActivationServer();
  const fake = createFakeMqttTransport();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-mqtt-runtime-"));
  const commandDirectory = path.join(rootDir, "commands");
  const core = new ActionExecutorCore();
  let executions = 0;
  let releaseExecution: (() => void) | undefined;
  const executionGate = new Promise<void>(resolve => { releaseExecution = resolve; });
  core.registerAction("test_duplicate", async (_payload, context) => {
    executions += 1;
    await executionGate;
    context.sendResp({ id: context.messageId, action: context.action, success: true, payload: { executions } });
  });
  const runtime = await startLocalAgent({
    sessionId: "mqtt-duplicate-session",
    backendApiUrl: activationServer.baseUrl,
    deviceKey: "management-credential",
    deviceId: "22222222-2222-4222-8222-222222222222",
    rootDir,
    core,
    transport: "mqtt",
    runtimeTransport: fake.transport,
    commandJournal: { storageDirectory: commandDirectory },
    logger: { info() {}, warn() {}, error() {} },
  });

  try {
    await fake.registered({
      kind: "registered",
      deviceId: "22222222-2222-4222-8222-222222222222",
      eventAcknowledgments: true,
      features: ["device_event_ack", "command_deduplication", "artifact_transfer_v1"],
    });
    const command = {
      id: "55555555-5555-4555-8555-555555555555",
      action: "test_duplicate",
      payload: {},
      commandHash: "a".repeat(64),
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
    };
    const first = fake.command(command);
    await waitUntil(() => executions === 1);
    const duplicate = fake.command(command);
    releaseExecution?.();
    await Promise.all([first, duplicate]);

    assert.equal(executions, 1);
    assert.deepEqual(fake.receipts, [command.id]);
    assert.equal(fake.results.length, 2);
    assert.equal(fake.results.every(result => result.success), true);
  } finally {
    runtime.stop();
    await activationServer.close();
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});
