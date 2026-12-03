import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { ActionExecutorCore } from "@gaia-framework/action-executor-core";
import { WebSocketServer } from "ws";
import { startLocalAgent } from "../runtime/LocalAgentRuntime.js";
import { startLocalAgentService } from "../service/LocalAgentService.js";
import type { LocalAgentLifecycleEvent } from "../runtime/types.js";

type SmokeAction = {
  id: string;
  action: string;
  payload?: Record<string, unknown>;
};

process.env.GAIA_DISPLAY_BACKEND ??= "headless";

const allowedActions: SmokeAction[] = [
  { id: "smoke-cwd", action: "local_agent_get_current_working_directory" },
  { id: "smoke-write", action: "local_agent_write_file", payload: { path: "smoke.txt", content: "hello from local agent smoke" } },
  { id: "smoke-read", action: "local_agent_read_file", payload: { path: "smoke.txt" } },
  { id: "smoke-exec", action: "local_agent_execute_shell_command", payload: { command: `"${process.execPath}" -e "console.log('ok')"` } },
  { id: "smoke-lights-on", action: "lights_turn_on", payload: { zone: "office" } },
  { id: "smoke-error", action: "local_agent_read_file", payload: { path: "../outside.txt" } },
];

async function main() {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-local-agent-smoke-"));
  let nextSession = 1;

  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/v1/sessions/local-agent") {
      if (req.headers.authorization !== "Bearer smoke-user-token") {
        res.statusCode = 401;
        res.end();
        return;
      }

      let body = "";
      req.on("data", chunk => { body += chunk; });
      req.on("end", () => {
        const parsed = body ? JSON.parse(body) : {};
        const sessionId = `smoke-session-${nextSession++}`;
        const session = { sessionId, status: "pending", label: parsed.label };
        res.statusCode = 201;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(session));
      });
      return;
    }

    if (req.method === "POST" && req.url === "/api/v1/sessions/local-agent/verify") {
      if (req.headers.authorization !== "Bearer smoke-user-token") {
        res.statusCode = 401;
        res.end();
        return;
      }

      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ access_token: "smoke-scoped-local-agent-token" }));
      return;
    }

    res.statusCode = 404;
    res.end();
  });
  const wss = new WebSocketServer({ server, path: "/local-agent" });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Unexpected smoke server address");
  const backendApiUrl = `http://127.0.0.1:${address.port}/api/v1`;
  const backendWsUrl = `ws://127.0.0.1:${address.port}/local-agent`;

  const createResponse = await fetch(`${backendApiUrl}/sessions/local-agent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer smoke-user-token" },
    body: JSON.stringify({ label: "Smoke local agent" }),
  });
  if (!createResponse.ok) {
    throw new Error(`Smoke session create failed: ${createResponse.status}`);
  }
  const created = await createResponse.json() as { sessionId: string };

  const responses = new Map<string, any>();
  const lifecycleEvents: LocalAgentLifecycleEvent[] = [];
  const lightState = new Map<string, { on: boolean }>();
  const core = new ActionExecutorCore();
  core.registerAction("lights_turn_on", async (payload, context) => {
    const zone = typeof payload?.zone === "string" ? payload.zone : "default";
    lightState.set(zone, { on: true });
    context.sendResp({
      id: context.messageId,
      action: context.action,
      success: true,
      payload: { zone, on: true },
    });
  });
  let hello: any;
  const done = new Promise<void>((resolve, reject) => {
    wss.once("connection", (socket) => {
      socket.on("message", (message) => {
        const parsed = JSON.parse(message.toString());
        if (parsed.type === "local_agent_hello") {
          hello = parsed.payload;
          socket.send(JSON.stringify({
            type: "local_agent_device_registered",
            payload: { deviceId: "smoke-device-1" },
          }));
          return;
        }

        if (parsed.type === "local_agent_heartbeat" || typeof parsed.id !== "string") {
          return;
        }

        responses.set(parsed.id, parsed);
        if (responses.size === allowedActions.length) {
          resolve();
        }
      });

      allowedActions.forEach((action, index) => {
        setTimeout(() => socket.send(JSON.stringify(action)), 50 * (index + 1));
      });

      socket.on("error", reject);
    });
  });

  const runtime = await startLocalAgent({
    sessionId: created.sessionId,
    backendApiUrl,
    backendWsUrl,
    apiAccessKey: "smoke-user-token",
    rootDir,
    core,
    onLifecycleEvent: (event) => { lifecycleEvents.push(event); },
  });

  await done;

  if (!hello || hello.workingDirectory !== rootDir || hello.allowedRoots?.[0] !== rootDir) {
    throw new Error(`Smoke hello payload was not valid: ${JSON.stringify(hello)}`);
  }

  const requiredSuccess = ["smoke-cwd", "smoke-write", "smoke-read", "smoke-exec", "smoke-lights-on"];
  for (const id of requiredSuccess) {
    if (responses.get(id)?.success !== true) {
      throw new Error(`Smoke action ${id} failed: ${JSON.stringify(responses.get(id))}`);
    }
  }
  if (responses.get("smoke-lights-on")?.payload?.on !== true || lightState.get("office")?.on !== true) {
    throw new Error(`Smoke custom lights action did not update state: ${JSON.stringify(responses.get("smoke-lights-on"))}`);
  }

  if (responses.get("smoke-error")?.success !== false) {
    throw new Error("Smoke error action did not fail as expected");
  }

  runtime.stop();
  assertLifecycleEvents(lifecycleEvents, [
    ["starting", "normal"],
    ["verifying_session", "normal"],
    ["connecting", "normal"],
    ["connected", "normal"],
    ["registered", "normal"],
    ["error", "action_failed"],
    ["disconnecting", "normal"],
    ["stopped", "normal"],
  ]);
  if (!lifecycleEvents.some(event => event.state === "registered" && event.deviceId === "smoke-device-1")) {
    throw new Error(`Smoke lifecycle did not include registered device event: ${JSON.stringify(lifecycleEvents)}`);
  }
  if (JSON.stringify(lifecycleEvents).includes("smoke-user-token") || JSON.stringify(lifecycleEvents).includes("smoke-scoped-local-agent-token")) {
    throw new Error("Smoke lifecycle events leaked auth tokens");
  }

  const denySessionId = "smoke-deny-shell";
  const denyLifecycleEvents: LocalAgentLifecycleEvent[] = [];
  const denyResponsePromise = new Promise<any>((resolve, reject) => {
    wss.once("connection", (socket) => {
      socket.on("message", (message) => {
        const parsed = JSON.parse(message.toString());
        if (parsed.type === "local_agent_hello") {
          socket.send(JSON.stringify({
            type: "local_agent_device_registered",
            payload: { deviceId: "smoke-device-deny-shell" },
          }));
          return;
        }

        if (parsed.type === "local_agent_heartbeat" || typeof parsed.id !== "string") {
          return;
        }

        if (parsed.id === "smoke-deny-shell") {
          resolve(parsed);
        }
      });
      socket.on("error", reject);
      setTimeout(() => socket.send(JSON.stringify({
        id: "smoke-deny-shell",
        action: "local_agent_execute_shell_command",
        payload: { command: `"${process.execPath}" -e "console.log('no')"` },
      })), 50);
    });
  });

  const denyRuntime = await startLocalAgent({
    sessionId: denySessionId,
    backendApiUrl,
    backendWsUrl,
    apiAccessKey: "smoke-user-token",
    rootDir,
    permissions: { shell: false },
    onLifecycleEvent: (event) => { denyLifecycleEvents.push(event); },
  });
  const denyResponse = await denyResponsePromise;
  if (denyResponse.success !== false || denyResponse.error !== "Unknown action: local_agent_execute_shell_command") {
    throw new Error(`Smoke deny-shell action did not fail as expected: ${JSON.stringify(denyResponse)}`);
  }

  denyRuntime.stop();
  if (!denyLifecycleEvents.some(event => event.state === "error" && event.reason === "action_failed")) {
    throw new Error(`Smoke lifecycle did not include rejected shell action event: ${JSON.stringify(denyLifecycleEvents)}`);
  }

  const reconnectLifecycleEvents: LocalAgentLifecycleEvent[] = [];
  const reconnectResponses = new Map<string, any>();
  let reconnectHelloCount = 0;
  const reconnectDone = new Promise<void>((resolve, reject) => {
    const onConnection = (socket: any) => {
      socket.on("message", (message: Buffer) => {
        const parsed = JSON.parse(message.toString());
        if (parsed.type === "local_agent_hello") {
          reconnectHelloCount += 1;
          socket.send(JSON.stringify({
            type: "local_agent_device_registered",
            payload: { deviceId: "smoke-reconnect-device" },
          }));

          if (reconnectHelloCount === 1) {
            setTimeout(() => socket.close(), 25);
          } else {
            if (parsed.payload.deviceId !== "smoke-reconnect-device") {
              reject(new Error(`Reconnect did not reuse device id: ${JSON.stringify(parsed)}`));
              return;
            }

            setTimeout(() => socket.send(JSON.stringify({
              id: "smoke-reconnect-cwd",
              action: "local_agent_get_current_working_directory",
            })), 25);
          }
          return;
        }

        if (parsed.type === "local_agent_heartbeat" || typeof parsed.id !== "string") {
          return;
        }

        reconnectResponses.set(parsed.id, parsed);
        if (parsed.id === "smoke-reconnect-cwd") {
          wss.off("connection", onConnection);
          resolve();
        }
      });
      socket.on("error", reject);
    };

    wss.on("connection", onConnection);
  });

  const reconnectService = await startLocalAgentService({
    backendApiUrl,
    backendWsUrl,
    apiAccessKey: "smoke-user-token",
    rootDir,
    createSession: async () => {
      const response = await fetch(`${backendApiUrl}/sessions/local-agent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer smoke-user-token" },
        body: JSON.stringify({ label: "Smoke reconnect local agent" }),
      });
      if (!response.ok) {
        throw new Error(`Smoke reconnect session create failed: ${response.status}`);
      }
      const session = await response.json() as { sessionId: string };
      return { sessionId: session.sessionId };
    },
    reconnect: { enabled: true, initialDelayMs: 10, maxDelayMs: 10, jitterRatio: 0 },
    onLifecycleEvent: (event) => { reconnectLifecycleEvents.push(event); },
  });

  await reconnectDone;
  if (reconnectResponses.get("smoke-reconnect-cwd")?.success !== true) {
    throw new Error(`Smoke reconnect action failed: ${JSON.stringify(reconnectResponses.get("smoke-reconnect-cwd"))}`);
  }
  if (reconnectHelloCount !== 2) {
    throw new Error(`Smoke reconnect expected 2 hello messages, saw ${reconnectHelloCount}`);
  }
  if (!reconnectLifecycleEvents.some(event => event.state === "retry_waiting")) {
    throw new Error(`Smoke reconnect lifecycle did not include retry_waiting: ${JSON.stringify(reconnectLifecycleEvents)}`);
  }
  if (JSON.stringify(reconnectLifecycleEvents).includes("smoke-user-token") || JSON.stringify(reconnectLifecycleEvents).includes("smoke-scoped-local-agent-token")) {
    throw new Error("Smoke reconnect lifecycle events leaked auth tokens");
  }
  reconnectService.stop();

  for (const client of wss.clients) client.terminate();
  wss.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));

  console.log(`Local agent smoke test passed with rootDir=${rootDir}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

function assertLifecycleEvents(
  events: LocalAgentLifecycleEvent[],
  expected: Array<[LocalAgentLifecycleEvent["state"], LocalAgentLifecycleEvent["reason"]]>,
) {
  for (const [state, reason] of expected) {
    if (!events.some(event => event.state === state && event.reason === reason)) {
      throw new Error(`Smoke lifecycle missing ${state}/${reason}: ${JSON.stringify(events)}`);
    }
  }
}
