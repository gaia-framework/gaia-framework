import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { WebSocketServer } from "ws";
import { startLocalAgentService, LocalAgentServiceInternals } from "./LocalAgentService.js";
import type { LocalAgentLifecycleEvent } from "../runtime/types.js";
import {
  canonicalizeRealtimeMediaStart,
  type RealtimeMediaLeaseControlMessage,
  type RealtimeMediaStartControlMessage,
} from "@gaia-framework/connected-device-protocol";

process.env.GAIA_DISPLAY_BACKEND ??= "headless";

async function waitUntil(assertion: () => boolean, timeoutMs = 500): Promise<void> {
  const startedAt = Date.now();
  while (!assertion()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error("Timed out waiting for assertion");
    }
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

async function createReconnectBackend(options?: { verifyStatus?: number }) {
  let verifyCount = 0;
  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/v1/sessions/local-agent/verify") {
      verifyCount += 1;
      if (options?.verifyStatus) {
        res.statusCode = options.verifyStatus;
        res.end();
        return;
      }

      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ access_token: `scoped-token-${verifyCount}` }));
      return;
    }

    res.statusCode = 404;
    res.end();
  });
  const wss = new WebSocketServer({ server, path: "/local-agent" });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Unexpected server address");

  return {
    port: address.port,
    wss,
    get verifyCount() { return verifyCount; },
    close: async () => {
      for (const client of wss.clients) {
        client.terminate();
      }
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("service reconnect creates a fresh session and reuses registered device id", async () => {
  const backend = await createReconnectBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-service-"));
  const sessions = ["session-1", "session-2"];
  const helloMessages: any[] = [];
  const lifecycleEvents: LocalAgentLifecycleEvent[] = [];

  backend.wss.on("connection", (socket) => {
    socket.on("message", (message) => {
      const parsed = JSON.parse(message.toString());
      if (parsed.type === "local_agent_hello") {
        helloMessages.push(parsed);
        socket.send(JSON.stringify({
          type: "local_agent_device_registered",
          payload: { deviceId: "device-stable" },
        }));

        if (helloMessages.length === 1) {
          setTimeout(() => socket.close(), 10);
        }
      }
    });
  });

  const service = await startLocalAgentService({
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    createSession: async () => ({ sessionId: sessions.shift() ?? "unexpected" }),
    reconnect: { enabled: true, initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
    heartbeatIntervalMs: 1_000,
    logger: { info() { }, warn() { }, error() { } },
    onLifecycleEvent: event => { lifecycleEvents.push(event); },
  });

  await waitUntil(() => helloMessages.length === 2);

  assert.equal(helloMessages[0].payload.deviceId, undefined);
  assert.equal(helloMessages[1].payload.deviceId, "device-stable");
  const retryWaiting = lifecycleEvents.find(event => event.state === "retry_waiting");
  const reconnecting = lifecycleEvents.find(event => event.state === "reconnecting");
  assert.equal(retryWaiting?.details?.attempt, 1);
  assert.equal(reconnecting?.details?.attempt, 1);

  service.stop();
  await backend.close();
});

test("service preserves one lease-authorized publisher across control-session replacement", async () => {
  const backend = await createReconnectBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-media-reconnect-"));
  const sessions = ["session-media-1", "session-media-2"];
  const initialLeaseExpiresAt = new Date(Date.now() + 500).toISOString();
  const renewedLeaseExpiresAt = new Date(Date.now() + 3_000).toISOString();
  let connectionCount = 0;
  let starts = 0;
  let stops = 0;
  let replacementLiveState = false;
  let resolveClosed!: () => void;
  const closed = new Promise<{ state: "stopped" }>(resolve => {
    resolveClosed = () => resolve({ state: "stopped" });
  });

  const startPayload = {
    sessionId: "media-session-1",
    revision: 1,
    sourceId: "camera-main",
    profileId: "video-720p15",
    leaseExpiresAt: initialLeaseExpiresAt,
    grant: {
      mode: "whip" as const,
      endpoint: "https://media.example.test/whip",
      bearerToken: "test-secret",
      expiresAt: initialLeaseExpiresAt,
    },
  };
  const startMessage: RealtimeMediaStartControlMessage = {
    type: "realtime_media_start",
    messageId: "start-media-1",
    sentAt: new Date().toISOString(),
    expiresAt: initialLeaseExpiresAt,
    payload: {
      ...startPayload,
      controlHash: createHash("sha256").update(canonicalizeRealtimeMediaStart(startPayload)).digest("hex"),
    },
  };

  backend.wss.on("connection", socket => {
    connectionCount += 1;
    const connectionNumber = connectionCount;
    socket.on("message", message => {
      const parsed = JSON.parse(message.toString());
      if (parsed.type === "local_agent_hello") {
        socket.send(JSON.stringify({
          type: "local_agent_device_registered",
          payload: {
            deviceId: "device-stable",
            protocol: { features: ["device_event_ack", "artifact_transfer_v1", "realtime_media_v1"] },
          },
        }));
        if (connectionNumber === 1) socket.send(JSON.stringify(startMessage));
        else {
          const lease: RealtimeMediaLeaseControlMessage = {
            type: "realtime_media_lease",
            messageId: "lease-media-2",
            sentAt: new Date().toISOString(),
            expiresAt: renewedLeaseExpiresAt,
            payload: {
              sessionId: "media-session-1",
              revision: 2,
              leaseExpiresAt: renewedLeaseExpiresAt,
            },
          };
          socket.send(JSON.stringify(lease));
        }
      }
      if (connectionNumber === 1
        && parsed.type === "realtime_media_start_ack"
        && parsed.payload?.status === "accepted") {
        socket.close(1008, "Unauthorized: session is no longer active");
      }
      if (connectionNumber === 2
        && parsed.type === "realtime_media_state"
        && parsed.payload?.state === "live") {
        replacementLiveState = true;
      }
    });
  });

  const service = await startLocalAgentService({
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    createSession: async () => ({ sessionId: sessions.shift() ?? "unexpected" }),
    reconnect: { enabled: true, initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
    heartbeatIntervalMs: 1_000,
    logger: { info() { }, warn() { }, error() { } },
    realtimeMedia: {
      sources: [{
        descriptor: {
          sourceId: "camera-main",
          kinds: ["video"],
          publisherModes: ["whip"],
          profiles: [{
            id: "video-720p15",
            kind: "video",
            codec: "h264",
            width: 1280,
            height: 720,
            framesPerSecond: 15,
          }],
        },
        start: async () => {
          starts += 1;
          return {
            closed,
            stop: async () => {
              stops += 1;
              resolveClosed();
            },
          };
        },
      }],
    },
  });

  await waitUntil(() => connectionCount === 2 && replacementLiveState, 1_500);
  assert.equal(starts, 1);
  assert.equal(stops, 0);
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(stops, 0, "Publisher stopped at the original control channel's lease deadline");

  service.stop();
  await waitUntil(() => stops === 1);
  await backend.close();
  await fs.rm(rootDir, { recursive: true, force: true });
});

test("service resends cached capability refresh after reconnect registration", async () => {
  const backend = await createReconnectBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-service-"));
  const sessions = ["session-1", "session-2"];
  const helloMessages: any[] = [];
  const capabilityUpdates: any[] = [];
  let firstCapabilityUpdateSeen = false;

  const secondCapabilityUpdate = new Promise<any>((resolve) => {
    backend.wss.on("connection", (socket) => {
      socket.on("message", (message) => {
        const parsed = JSON.parse(message.toString());
        if (parsed.type === "local_agent_hello") {
          helloMessages.push(parsed);
          socket.send(JSON.stringify({
            type: "local_agent_device_registered",
            payload: { deviceId: "device-stable" },
          }));
        }
        if (parsed.type === "local_agent_capability_update") {
          capabilityUpdates.push(parsed);
          if (helloMessages.length === 1 && !firstCapabilityUpdateSeen) {
            firstCapabilityUpdateSeen = true;
            setTimeout(() => socket.close(), 10);
          }
          if (helloMessages.length === 2) {
            resolve(parsed);
          }
        }
      });
    });
  });

  const service = await startLocalAgentService({
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    createSession: async () => ({ sessionId: sessions.shift() ?? "unexpected" }),
    reconnect: { enabled: true, initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
    heartbeatIntervalMs: 1_000,
    logger: { info() { }, warn() { }, error() { } },
  });

  await waitUntil(() => helloMessages.length === 1);
  service.refreshCapabilities({
    supportedActions: ["local_agent_read_file"],
  });

  const update = await secondCapabilityUpdate;
  assert.equal(helloMessages.length, 2);
  assert.equal(capabilityUpdates.length >= 2, true);
  assert.equal(update.payload.snapshotVersion, 1);
  assert.equal(update.payload.supportedActions.includes("local_agent_read_file"), true);

  service.stop();
  await backend.close();
});

test("service lifecycle callback failures do not break connection", async () => {
  const backend = await createReconnectBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-service-"));
  const helloMessages: any[] = [];
  const warnMessages: string[] = [];
  let callbackCount = 0;

  backend.wss.on("connection", (socket) => {
    socket.on("message", (message) => {
      const parsed = JSON.parse(message.toString());
      if (parsed.type === "local_agent_hello") {
        helloMessages.push(parsed);
      }
    });
  });

  const service = await startLocalAgentService({
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    createSession: async () => ({ sessionId: "session-callback-failure" }),
    heartbeatIntervalMs: 1_000,
    logger: {
      info() { },
      warn(message) { warnMessages.push(message); },
      error() { },
    },
    onLifecycleEvent: () => {
      callbackCount += 1;
      if (callbackCount === 1) {
        throw new Error("sync callback failure");
      }
      if (callbackCount === 2) {
        return Promise.reject(new Error("async callback failure"));
      }
    },
  });

  await waitUntil(() => helloMessages.length === 1);
  await waitUntil(() => warnMessages.length >= 2);

  assert.equal(callbackCount >= 2, true);
  assert.equal(warnMessages.some(message => message.includes("sync callback failure")), true);
  assert.equal(warnMessages.some(message => message.includes("async callback failure")), true);

  service.stop();
  await backend.close();
});

test("service stop cancels a pending reconnect", async () => {
  const backend = await createReconnectBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-service-"));
  let createSessionCount = 0;
  let firstSocketClosed = false;

  backend.wss.on("connection", (socket) => {
    socket.on("message", (message) => {
      const parsed = JSON.parse(message.toString());
      if (parsed.type === "local_agent_hello" && !firstSocketClosed) {
        firstSocketClosed = true;
        socket.close();
      }
    });
  });

  const service = await startLocalAgentService({
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    createSession: async () => ({ sessionId: `session-${++createSessionCount}` }),
    reconnect: { enabled: true, initialDelayMs: 100, maxDelayMs: 100, jitterRatio: 0 },
    heartbeatIntervalMs: 1_000,
    logger: { info() { }, warn() { }, error() { } },
  });

  await waitUntil(() => firstSocketClosed);
  service.stop();
  await new Promise(resolve => setTimeout(resolve, 150));

  assert.equal(createSessionCount, 1);
  await backend.close();
});

test("service does not retry a normal user disconnect", async () => {
  const backend = await createReconnectBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-service-"));
  let createSessionCount = 0;
  let firstSocketClosed = false;
  const lifecycleEvents: LocalAgentLifecycleEvent[] = [];

  backend.wss.on("connection", (socket) => {
    socket.on("message", (message) => {
      const parsed = JSON.parse(message.toString());
      if (parsed.type === "local_agent_hello" && !firstSocketClosed) {
        firstSocketClosed = true;
        socket.close(1000, "user_disconnect");
      }
    });
  });

  const service = await startLocalAgentService({
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    createSession: async () => ({ sessionId: `session-${++createSessionCount}` }),
    reconnect: { enabled: true, initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
    heartbeatIntervalMs: 1_000,
    logger: { info() { }, warn() { }, error() { } },
    onLifecycleEvent: event => { lifecycleEvents.push(event); },
  });

  await waitUntil(() => lifecycleEvents.some(event => event.state === "disconnected" && event.reason === "normal"));
  await new Promise(resolve => setTimeout(resolve, 25));

  assert.equal(createSessionCount, 1);
  assert.equal(lifecycleEvents.some(event => event.state === "retry_waiting"), false);

  service.stop();
  await backend.close();
});

test("service does not retry permanent auth failure", async () => {
  const backend = await createReconnectBackend({ verifyStatus: 401 });
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-service-"));
  let createSessionCount = 0;
  const lifecycleEvents: LocalAgentLifecycleEvent[] = [];

  const service = await startLocalAgentService({
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    createSession: async () => ({ sessionId: `session-${++createSessionCount}` }),
    reconnect: { enabled: true, initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
    logger: { info() { }, warn() { }, error() { } },
    onLifecycleEvent: event => { lifecycleEvents.push(event); },
  });

  await waitUntil(() => lifecycleEvents.some(event => event.reason === "auth_failed"));
  await new Promise(resolve => setTimeout(resolve, 25));

  assert.equal(createSessionCount, 1);
  assert.equal(backend.verifyCount, 1);

  service.stop();
  await backend.close();
});

test("service backoff caps delay and applies jitter", () => {
  const jittered = LocalAgentServiceInternals.calculateBackoffDelay(2, 100, 1_000, 0.25);
  assert.equal(jittered >= 150, true);
  assert.equal(jittered <= 250, true);
  assert.equal(LocalAgentServiceInternals.calculateBackoffDelay(10, 100, 1_000, 0), 1_000);
});

test("service preserves typed permanent configuration failures", () => {
  assert.equal(
    LocalAgentServiceInternals.inferErrorReason({ reason: "invalid_configuration" }),
    "invalid_configuration",
  );
});
