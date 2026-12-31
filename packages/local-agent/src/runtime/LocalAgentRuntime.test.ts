import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type WebSocket from "ws";
import { WebSocketServer } from "ws";
import { ActionExecutorCore } from "@gaia-framework/action-executor-core";
import { startLocalAgent } from "./LocalAgentRuntime.js";

process.env.GAIA_DISPLAY_BACKEND ??= "headless";

function createTestLogger() {
  const infoMessages: string[] = [];
  const warnMessages: string[] = [];
  const errorMessages: string[] = [];

  return {
    logger: {
      info(message: string) { infoMessages.push(message); },
      warn(message: string) { warnMessages.push(message); },
      error(message: string) { errorMessages.push(message); },
    },
    infoMessages,
    warnMessages,
    errorMessages,
  };
}

async function waitUntil(assertion: () => boolean, timeoutMs = 250): Promise<void> {
  const startedAt = Date.now();
  while (!assertion()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error("Timed out waiting for assertion");
    }
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

async function withTimeout<T>(promise: Promise<T>, label: string, timeoutMs = 1_000): Promise<T> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function createFakeBackend(renew = false) {
  let verification = 0;
  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/v1/sessions/local-agent/verify") {
      assert.equal(req.headers.authorization, "Bearer user-token");
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(renew ? {
        access_token: "scoped-" + ++verification, expires_in: 1, socket_renewal: true,
      } : { access_token: "scoped-local-agent-token" }));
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
    close: async () => {
      for (const client of wss.clients) {
        client.terminate();
      }
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("connects, dispatches actions, and sends standardized responses", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));

  const messages: any[] = [];
  let connectedSocket: WebSocket | undefined;
  const responsePromise = new Promise<any>((resolve, reject) => {
    backend.wss.on("connection", (socket, req) => {
      try {
        connectedSocket = socket;
        assert.equal(req.headers.authorization, "Bearer scoped-local-agent-token");
        assert.match(req.url ?? "", /sessionId=session-1/);
        socket.on("message", (message) => {
          const parsed = JSON.parse(message.toString());
          messages.push(parsed);
          if (parsed.id === "action-1") resolve(parsed);
        });
      } catch (error) {
        reject(error);
      }
    });
  });

  const runtime = await startLocalAgent({
    sessionId: "session-1",
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    deviceKey: "user-token",
    rootDir,
    logger: { info() { }, warn() { }, error() { } },
  });

  try {
    await waitUntil(() => Boolean(connectedSocket));
    connectedSocket!.send(JSON.stringify({
      id: "action-1",
      action: "local_agent_write_file",
      payload: { path: "hello.txt", content: "hello" },
    }));

    const response = await withTimeout(responsePromise, "action-1 response");
    assert.equal(messages[0].type, "local_agent_hello");
    assert.equal(messages[0].payload.workingDirectory, rootDir);
    assert.deepEqual(messages[0].payload.allowedRoots, [rootDir]);
    assert.deepEqual(messages[0].payload.permissions, { read: true, write: true, shell: true, gui: true });
    assert.equal(messages[0].payload.supportedActions.includes("local_agent_write_file"), true);
    assert.deepEqual(messages[0].payload.protocol, {
      version: 1,
      features: ["device_event_ack", "command_deduplication", "artifact_transfer_v1", "realtime_media_v1"],
    });
    assert.equal(messages[0].payload.actionDescriptors.some((descriptor: any) =>
      descriptor.action === "local_agent_write_file"
      && descriptor.capability === "files"
      && descriptor.kind === "actuator"
    ), true);
    assert.deepEqual(response, {
      id: "action-1",
      action: "local_agent_write_file",
      success: true,
      payload: { result: "File written successfully" },
    });
    assert.equal(await fs.readFile(path.join(rootDir, "hello.txt"), "utf8"), "hello");
  } finally {
    runtime.stop();
    await backend.close();
  }
});

test("rejects a malformed realtime-media lease without terminating the runtime", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));
  const { logger, warnMessages } = createTestLogger();
  let connectedSocket: WebSocket | undefined;
  const responsePromise = new Promise<any>((resolve) => {
    backend.wss.on("connection", (socket) => {
      connectedSocket = socket;
      socket.on("message", (message) => {
        const parsed = JSON.parse(message.toString());
        if (parsed.id === "action-after-malformed-lease") resolve(parsed);
      });
    });
  });

  const runtime = await startLocalAgent({
    sessionId: "session-malformed-realtime-media",
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    deviceKey: "user-token",
    rootDir,
    logger,
  });

  try {
    await waitUntil(() => Boolean(connectedSocket));
    connectedSocket!.send(JSON.stringify({
      type: "realtime_media_lease",
      messageId: "malformed-lease-1",
      sentAt: new Date().toISOString(),
      payload: {
        sessionId: "media-session-1",
        revision: 2,
        leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    }));
    connectedSocket!.send(JSON.stringify({
      id: "action-after-malformed-lease",
      action: "local_agent_write_file",
      payload: { path: "runtime-still-alive.txt", content: "alive" },
    }));

    const response = await withTimeout(responsePromise, "action after malformed realtime-media lease");
    assert.equal(response.success, true);
    assert.equal(await fs.readFile(path.join(rootDir, "runtime-still-alive.txt"), "utf8"), "alive");
    assert.deepEqual(warnMessages, ["Malformed WebSocket realtime-media control message rejected safely."]);
    assert.equal(warnMessages.some(message => message.includes("expiresAt")), false);
  } finally {
    runtime.stop();
    await backend.close();
  }
});

test("omits GUI actions from supportedActions when display backend is headless", async () => {
  const previousBackend = process.env.GAIA_DISPLAY_BACKEND;
  process.env.GAIA_DISPLAY_BACKEND = "headless";
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));

  try {
    const helloPromise = new Promise<any>((resolve) => {
      backend.wss.on("connection", (socket) => {
        socket.on("message", (message) => {
          const parsed = JSON.parse(message.toString());
          if (parsed.type === "local_agent_hello") resolve(parsed);
        });
      });
    });

    const runtime = await startLocalAgent({
      sessionId: "session-headless",
      backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
      backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
      deviceKey: "user-token",
      rootDir,
      logger: { info() { }, warn() { }, error() { } },
    });

    const hello = await helloPromise;
    assert.equal(hello.payload.supportedActions.includes("local_agent_read_file"), true);
    assert.equal(hello.payload.supportedActions.includes("local_agent_execute_shell_command"), true);
    assert.equal(hello.payload.supportedActions.includes("gui_screenshot"), false);
    assert.equal(hello.payload.supportedActions.includes("local_agent_take_screenshot"), false);
    assert.equal(hello.payload.supportedActions.includes("gui_click"), false);
    assert.equal(hello.payload.supportedActions.includes("local_agent_type_text"), false);
    assert.equal(hello.payload.supportedActions.includes("local_agent_keypress"), false);
    assert.equal(hello.payload.actionDescriptors.some((descriptor: any) => descriptor.action === "local_agent_read_file"), true);
    assert.equal(hello.payload.actionDescriptors.some((descriptor: any) => descriptor.action === "gui_screenshot"), false);
    assert.equal(hello.payload.actionDescriptors.some((descriptor: any) => descriptor.action === "local_agent_take_screenshot"), false);

    runtime.stop();
  } finally {
    if (previousBackend === undefined) {
      delete process.env.GAIA_DISPLAY_BACKEND;
    } else {
      process.env.GAIA_DISPLAY_BACKEND = previousBackend;
    }
    await backend.close();
  }
});

test("filters action descriptors when supportedActions is explicitly overridden", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));

  try {
    const helloPromise = new Promise<any>((resolve) => {
      backend.wss.on("connection", (socket) => {
        socket.on("message", (message) => {
          const parsed = JSON.parse(message.toString());
          if (parsed.type === "local_agent_hello") resolve(parsed);
        });
      });
    });

    const runtime = await startLocalAgent({
      sessionId: "session-filtered-descriptors",
      backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
      backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
      apiAccessKey: "user-token",
      rootDir,
      supportedActions: ["local_agent_read_file"],
      logger: { info() { }, warn() { }, error() { } },
    });

    const hello = await helloPromise;
    assert.deepEqual(hello.payload.supportedActions, ["local_agent_read_file"]);
    assert.deepEqual(hello.payload.actionDescriptors.map((descriptor: any) => descriptor.action), ["local_agent_read_file"]);

    runtime.stop();
  } finally {
    await backend.close();
  }
});

test("capability refresh send failure does not throw and keeps retry state", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));
  const { logger, warnMessages } = createTestLogger();

  try {
    const helloPromise = new Promise<void>((resolve) => {
      backend.wss.on("connection", (socket) => {
        socket.on("message", (message) => {
          const parsed = JSON.parse(message.toString());
          if (parsed.type === "local_agent_hello") resolve();
        });
      });
    });

    const runtime = await startLocalAgent({
      sessionId: "session-capability-send-failure",
      backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
      backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
      deviceKey: "user-token",
      rootDir,
      logger,
    });
    await helloPromise;

    const originalSend = runtime.socket!.send.bind(runtime.socket!);
    (runtime.socket as any).send = () => {
      throw new Error("socket closed during send");
    };

    assert.doesNotThrow(() => {
      const sent = runtime.refreshCapabilities({
        snapshotVersion: 1,
        correlationId: "cap.test.1",
        supportedActions: ["local_agent_read_file"],
      });
      assert.equal(sent, false);
    });
    assert.equal(warnMessages.some(message => message.includes("socket closed during send")), true);

    (runtime.socket as any).send = originalSend;
    runtime.stop();
  } finally {
    await backend.close();
  }
});

test("advertises and emits device events", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));

  try {
    const messages: any[] = [];
    const eventPromise = new Promise<any>((resolve) => {
      backend.wss.on("connection", (socket) => {
        socket.on("message", (message) => {
          const parsed = JSON.parse(message.toString());
          messages.push(parsed);
          if (parsed.type === "device_event") resolve(parsed);
        });
      });
    });

    const runtime = await startLocalAgent({
      sessionId: "session-device-events",
      backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
      backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
      apiAccessKey: "user-token",
      rootDir,
      supportedEvents: ["sensor.temperature.reading"],
      eventDescriptors: [
        {
          event: "sensor.temperature.reading",
          capability: "temperature",
          capabilityLabel: "Temperature",
          label: "Temperature reading",
        },
        {
          event: "button.pressed",
          capability: "buttons",
          capabilityLabel: "Buttons",
          label: "Button pressed",
        },
      ],
      logger: { info() { }, warn() { }, error() { } },
    });

    await waitUntil(() => messages.some(message => message.type === "local_agent_hello"));
    const hello = messages.find(message => message.type === "local_agent_hello");
    assert.deepEqual(hello.payload.supportedEvents, ["sensor.temperature.reading"]);
    assert.deepEqual(hello.payload.eventDescriptors, [
      {
        event: "sensor.temperature.reading",
        capability: "temperature",
        capabilityLabel: "Temperature",
        label: "Temperature reading",
      },
    ]);

    assert.equal(runtime.emitDeviceEvent({
      event: "sensor.temperature.reading",
      payload: { celsius: 22.4 },
      occurredAt: "2026-06-08T12:00:00.000Z",
    }), true);

    const event = await withTimeout(eventPromise, "device event");
    assert.match(event.sourceEventId, /^[0-9a-f-]{36}$/i);
    assert.deepEqual({ ...event, sourceEventId: undefined }, {
      type: "device_event",
      sourceEventId: undefined,
      event: "sensor.temperature.reading",
      occurredAt: "2026-06-08T12:00:00.000Z",
      payload: { celsius: 22.4 },
      severity: "info",
      deliveryMode: "best_effort",
    });

    assert.equal(runtime.emitDeviceEvent({ event: "button.pressed" }), false);
    runtime.stop();
  } finally {
    await backend.close();
  }
});

test("fails visibly when the backend omits acknowledged-event support", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));
  const lifecycleEvents: any[] = [];

  try {
    backend.wss.on("connection", (socket) => {
      socket.on("message", (message) => {
        const parsed = JSON.parse(message.toString());
        if (parsed.type === "local_agent_hello") {
          socket.send(JSON.stringify({
            type: "local_agent_device_registered",
            payload: { deviceId: "device-old-backend" },
          }));
        }
      });
    });

    const runtime = await startLocalAgent({
      sessionId: "session-reliable-old-backend",
      backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
      backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
      apiAccessKey: "user-token",
      rootDir,
      supportedEvents: ["sensor.motion.detected"],
      eventDescriptors: [{
        event: "sensor.motion.detected",
        capability: "motion",
        capabilityLabel: "Motion",
        label: "Motion detected",
        delivery: { mode: "durable_event", maximumAgeMs: 120_000 },
      }],
      eventDelivery: { storageDirectory: await fs.mkdtemp(path.join(os.tmpdir(), "gaia-event-outbox-")) },
      onLifecycleEvent: event => { lifecycleEvents.push(event); },
      logger: { info() { }, warn() { }, error() { } },
    });

    await waitUntil(() => lifecycleEvents.some(event => event.reason === "device_event_delivery_failed"));
    assert.equal(runtime.emitDeviceEvent({ event: "sensor.motion.detected" }), true);
    assert.equal(
      lifecycleEvents.some(event => event.reason === "device_event_delivery_failed" && event.state === "error"),
      true,
    );
    runtime.stop();
  } finally {
    await backend.close();
  }
});

test("capability refresh preserves Code-only action scope", async t => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-code-refresh-"));
  t.after(async () => {
    await backend.close();
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  const messages: Array<{ type: string; payload: { supportedActions: string[] } }> = [];
  backend.wss.on("connection", socket => {
    socket.on("message", message => messages.push(JSON.parse(message.toString())));
  });

  const runtime = await startLocalAgent({
    sessionId: "session-code-only",
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    codeConfig: path.join(rootDir, "code.json"),
    logger: { info() { }, warn() { }, error() { } },
  });
  try {
    await waitUntil(() => messages.some(message => message.type === "local_agent_hello"));
    assert.equal(runtime.refreshCapabilities({
      snapshotVersion: 1,
      correlationId: "cap.code-only.1",
      supportedActions: ["local_agent_read_file"],
    }), true);
    const update = () => messages.find(message => message.type === "local_agent_capability_update");
    await waitUntil(() => Boolean(update()));
    assert.deepEqual(update()?.payload.supportedActions, ["local_agent_code_workspace"]);
  } finally {
    runtime.stop();
  }
});

test("capability refresh can clear advertised events and event descriptors", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));

  try {
    const messages: any[] = [];
    backend.wss.on("connection", (socket) => {
      socket.on("message", (message) => {
        messages.push(JSON.parse(message.toString()));
      });
    });

    const runtime = await startLocalAgent({
      sessionId: "session-clear-events",
      backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
      backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
      apiAccessKey: "user-token",
      rootDir,
      supportedEvents: ["sensor.temperature.reading"],
      eventDescriptors: [{
        event: "sensor.temperature.reading",
        capability: "temperature",
        capabilityLabel: "Temperature",
        label: "Temperature reading",
      }],
      logger: { info() { }, warn() { }, error() { } },
    });

    await waitUntil(() => messages.some(message => message.type === "local_agent_hello"));
    assert.equal(runtime.refreshCapabilities({
      snapshotVersion: 1,
      correlationId: "cap.clear-events.1",
      supportedEvents: [],
      eventDescriptors: [],
    }), true);

    await waitUntil(() => messages.some(message => message.type === "local_agent_capability_update"));
    const update = messages.find(message => message.type === "local_agent_capability_update");
    assert.deepEqual(update.payload.supportedEvents, []);
    assert.deepEqual(update.payload.eventDescriptors, []);

    runtime.stop();
  } finally {
    await backend.close();
  }
});

test("sends error responses for failed actions", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));
  let connectedSocket: WebSocket | undefined;

  const responsePromise = new Promise<any>((resolve) => {
    backend.wss.on("connection", (socket) => {
      connectedSocket = socket;
      socket.on("message", (message) => {
        const parsed = JSON.parse(message.toString());
        if (parsed.id === "action-2") resolve(parsed);
      });
    });
  });

  const runtime = await startLocalAgent({
    sessionId: "session-2",
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    logger: { info() { }, warn() { }, error() { } },
  });

  await waitUntil(() => Boolean(connectedSocket));
  connectedSocket!.send(JSON.stringify({
    id: "action-2",
    action: "local_agent_read_file",
    payload: { path: "../nope.txt" },
  }));

  const response = await withTimeout(responsePromise, "action-2 response");
  assert.equal(response.id, "action-2");
  assert.equal(response.action, "local_agent_read_file");
  assert.equal(response.success, false);
  assert.match(response.error, /escapes allowed local agent roots/);

  runtime.stop();
  await backend.close();
});

test("does not register actions disabled by runtime permissions", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));
  let connectedSocket: WebSocket | undefined;

  const responsePromise = new Promise<any>((resolve) => {
    backend.wss.on("connection", (socket) => {
      connectedSocket = socket;
      socket.on("message", (message) => {
        const parsed = JSON.parse(message.toString());
        if (parsed.id === "deny-shell") resolve(parsed);
      });
    });
  });

  const runtime = await startLocalAgent({
    sessionId: "session-3",
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    permissions: { shell: false },
    logger: { info() { }, warn() { }, error() { } },
  });

  await waitUntil(() => Boolean(connectedSocket));
  connectedSocket!.send(JSON.stringify({
    id: "deny-shell",
    action: "local_agent_execute_shell_command",
    payload: { command: "node -e \"console.log('nope')\"" },
  }));

  const response = await withTimeout(responsePromise, "deny-shell response");
  assert.equal(response.success, false);
  assert.match(response.error, /Unknown action/);

  runtime.stop();
  await backend.close();
});

test("sends device id in hello and persists registration acknowledgements", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));
  let registeredDeviceId = "";

  const helloPromise = new Promise<any>((resolve) => {
    backend.wss.on("connection", (socket) => {
      socket.on("message", (message) => {
        const parsed = JSON.parse(message.toString());
        if (parsed.type === "local_agent_hello") {
          socket.send(JSON.stringify({
            type: "local_agent_device_registered",
            payload: { deviceId: "device-next" },
          }));
          resolve(parsed);
        }
      });
    });
  });

  const runtime = await startLocalAgent({
    sessionId: "session-4",
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    deviceId: "device-existing",
    onDeviceRegistered: (deviceId) => { registeredDeviceId = deviceId; },
    logger: { info() { }, warn() { }, error() { } },
  });

  const hello = await helloPromise;
  await new Promise(resolve => setTimeout(resolve, 25));

  assert.equal(hello.payload.deviceId, "device-existing");
  assert.equal(registeredDeviceId, "device-next");

  runtime.stop();
  await backend.close();
});

test("logs backend protocol errors without sending malformed action responses", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));
  const { logger, warnMessages } = createTestLogger();
  const messages: any[] = [];

  backend.wss.on("connection", (socket) => {
    socket.on("message", (message) => {
      const parsed = JSON.parse(message.toString());
      messages.push(parsed);
      if (parsed.type === "local_agent_hello") {
        socket.send(JSON.stringify({
          type: "error",
          data: "Local agent device registration failed.",
        }));
      }
    });
  });

  const runtime = await startLocalAgent({
    sessionId: "session-error",
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    heartbeatIntervalMs: 1_000,
    logger,
  });

  await waitUntil(() => warnMessages.includes("Local agent device registration failed."));
  await new Promise(resolve => setTimeout(resolve, 25));

  assert.equal(messages.some(message => message.action === "unknown"), false);

  runtime.stop();
  await backend.close();
});

test("sends heartbeat messages and includes registered device id", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));
  const heartbeats: any[] = [];

  const registeredHeartbeatPromise = new Promise<any>((resolve) => {
    backend.wss.on("connection", (socket) => {
      socket.on("message", (message) => {
        const parsed = JSON.parse(message.toString());
        if (parsed.type === "local_agent_hello") {
          socket.send(JSON.stringify({
            type: "local_agent_device_registered",
            payload: { deviceId: "device-next" },
          }));
        }
        if (parsed.type === "local_agent_heartbeat") {
          heartbeats.push(parsed);
          if (parsed.payload.deviceId === "device-next") {
            resolve(parsed);
          }
        }
      });
    });
  });

  const runtime = await startLocalAgent({
    sessionId: "session-5",
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    heartbeatIntervalMs: 10,
    logger: { info() { }, warn() { }, error() { } },
  });

  const heartbeat = await registeredHeartbeatPromise;
  assert.equal(heartbeat.payload.sessionId, "session-5");
  assert.equal(heartbeat.payload.deviceId, "device-next");
  assert.equal(typeof heartbeat.payload.sequence, "number");
  assert.equal(typeof heartbeat.payload.timestamp, "string");

  runtime.stop();
  const countAfterStop = heartbeats.length;
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(heartbeats.length, countAfterStop);
  await backend.close();
});

test("logs heartbeat startup once in normal mode without per-heartbeat logs", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));
  const { logger, infoMessages } = createTestLogger();

  const runtime = await startLocalAgent({
    sessionId: "session-6",
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    heartbeatIntervalMs: 10,
    logger,
  });

  await new Promise(resolve => setTimeout(resolve, 35));

  assert.equal(infoMessages.filter(message => message.includes("heartbeat active")).length, 1);
  assert.equal(infoMessages.filter(message => message.includes("heartbeat sent")).length, 0);
  assert.equal(infoMessages.filter(message => message.includes("heartbeat healthy")).length, 0);

  runtime.stop();
  await backend.close();
});

test("logs heartbeat summaries in verbose mode", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));
  const { logger, infoMessages } = createTestLogger();

  const runtime = await startLocalAgent({
    sessionId: "session-7",
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    heartbeatIntervalMs: 10,
    heartbeatLogMode: "verbose",
    heartbeatSummaryIntervalMs: 20,
    logger,
  });

  await waitUntil(() => infoMessages.some(message => message.includes("heartbeat healthy")));
  assert.equal(infoMessages.filter(message => message.includes("heartbeat active")).length, 1);
  assert.equal(infoMessages.filter(message => message.includes("heartbeat sent")).length, 0);

  runtime.stop();
  const summariesAfterStop = infoMessages.filter(message => message.includes("heartbeat healthy")).length;
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.equal(infoMessages.filter(message => message.includes("heartbeat healthy")).length, summariesAfterStop);
  await backend.close();
});

test("logs every heartbeat in trace mode", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));
  const { logger, infoMessages } = createTestLogger();

  const runtime = await startLocalAgent({
    sessionId: "session-8",
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    heartbeatIntervalMs: 10,
    heartbeatLogMode: "trace",
    logger,
  });

  await waitUntil(() => infoMessages.filter(message => message.includes("heartbeat sent")).length >= 2);
  assert.equal(infoMessages.filter(message => message.includes("heartbeat active")).length, 1);
  assert.equal(infoMessages.some(message => message.includes("sessionId=session-8")), true);

  runtime.stop();
  await backend.close();
});

test("emits lifecycle events for verify, connection, registration, and stop", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));
  const lifecycleEvents: any[] = [];

  backend.wss.on("connection", (socket) => {
    socket.on("message", (message) => {
      const parsed = JSON.parse(message.toString());
      if (parsed.type === "local_agent_hello") {
        socket.send(JSON.stringify({
          type: "local_agent_device_registered",
          payload: { deviceId: "device-lifecycle" },
        }));
      }
    });
  });

  const runtime = await startLocalAgent({
    sessionId: "session-lifecycle",
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    heartbeatIntervalMs: 1_000,
    logger: { info() { }, warn() { }, error() { } },
    onLifecycleEvent: (event) => { lifecycleEvents.push(event); },
  });

  await waitUntil(() => lifecycleEvents.some(event => event.state === "registered"));
  runtime.stop();

  assert.equal(lifecycleEvents.some(event => event.state === "verifying_session"), true);
  assert.equal(lifecycleEvents.some(event => event.state === "connecting"), true);
  assert.equal(lifecycleEvents.some(event => event.state === "connected"), true);
  assert.equal(lifecycleEvents.some(event => event.state === "registered" && event.deviceId === "device-lifecycle"), true);
  assert.equal(lifecycleEvents.some(event => event.state === "stopped"), true);
  assert.equal(lifecycleEvents.every(event => !JSON.stringify(event).includes("user-token")), true);

  await backend.close();
});

test("cancels an in-flight action when the WebSocket disconnects", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));
  let connectedSocket: WebSocket | undefined;
  let actionStarted = false;
  let actionCancelled = false;
  const core = new ActionExecutorCore();
  core.registerAction("test_wait_for_disconnect", async (_payload, context) => {
    actionStarted = true;
    await new Promise<void>((resolve) => {
      if (context.env.abortSignal?.aborted) {
        actionCancelled = true;
        resolve();
        return;
      }
      context.env.abortSignal?.addEventListener("abort", () => {
        actionCancelled = true;
        resolve();
      }, { once: true });
    });
  });

  backend.wss.on("connection", socket => {
    connectedSocket = socket;
  });
  const runtime = await startLocalAgent({
    sessionId: "session-disconnect-cancellation",
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    core,
    heartbeatIntervalMs: 1_000,
    logger: { info() { }, warn() { }, error() { } },
  });

  connectedSocket!.send(JSON.stringify({
    id: "action-disconnect",
    action: "test_wait_for_disconnect",
    payload: {},
  }));
  await waitUntil(() => actionStarted);
  connectedSocket!.terminate();
  await waitUntil(() => actionCancelled);

  runtime.stop();
  await backend.close();
});

test("emits one websocket_error lifecycle event for post-connect socket errors", async () => {
  const backend = await createFakeBackend();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-"));
  const lifecycleEvents: any[] = [];

  const runtime = await startLocalAgent({
    sessionId: "session-post-connect-error",
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    apiAccessKey: "user-token",
    rootDir,
    heartbeatIntervalMs: 1_000,
    logger: { info() { }, warn() { }, error() { } },
    onLifecycleEvent: (event) => { lifecycleEvents.push(event); },
  });

  await waitUntil(() => lifecycleEvents.some(event => event.state === "connected"));
  runtime.socket!.emit("error", new Error("post-connect socket failure"));
  await waitUntil(() => lifecycleEvents.some(event => event.reason === "websocket_error"));

  assert.equal(lifecycleEvents.filter(event => event.reason === "websocket_error").length, 1);

  runtime.stop();
  await backend.close();
});

test("emits backend-unreachable lifecycle event when verification cannot reach backend", async () => {
  const lifecycleEvents: any[] = [];
  await assert.rejects(
    startLocalAgent({
      sessionId: "session-unreachable",
      backendApiUrl: "http://127.0.0.1:1/api/v1",
      apiAccessKey: "user-token",
      logger: { info() { }, warn() { }, error() { } },
      onLifecycleEvent: (event) => { lifecycleEvents.push(event); },
    }),
  );

  assert.equal(lifecycleEvents.some(event =>
    event.state === "error" && event.reason === "backend_unreachable"
  ), true);
});
test("renews two scoped credentials without re-registering or exposing the device key", async () => {
  const backend = await createFakeBackend(true);
  let connections = 0;
  const received: string[] = [];
  const rotated = new Promise<void>((resolve) => {
    backend.wss.on("connection", (socket) => {
      connections++;
      socket.on("message", data => {
        const message = JSON.parse(data.toString());
        if (message.type !== "local_agent_auth_renew") return;
        received.push(message.token);
        socket.send(JSON.stringify({ type: "local_agent_auth_renewed" }));
        if (received.length === 2) resolve();
      });
    });
  });
  const runtime = await startLocalAgent({
    sessionId: "test-rotation",
    backendApiUrl: `http://127.0.0.1:${backend.port}/api/v1`,
    backendWsUrl: `ws://127.0.0.1:${backend.port}/local-agent`,
    deviceKey: "user-token",
    logger: { info() {}, warn() {}, error() {} },
  });
  try {
    await withTimeout(rotated, "second in-place renewal", 6_000);
    assert.equal(connections, 1);
    assert.deepEqual(received, ["scoped-2", "scoped-3"]);
  } finally {
    runtime.stop();
    await backend.close();
  }
});
