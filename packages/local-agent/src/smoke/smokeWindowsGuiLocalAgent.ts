import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocketServer } from "ws";
import { startLocalAgent } from "../runtime/LocalAgentRuntime.js";

type SmokeActionResponse = {
  id: string;
  action: string;
  success: boolean;
  payload?: any;
  error?: string;
};

if (process.platform !== "win32") {
  console.log(`Windows GUI local-agent smoke skipped on platform=${process.platform}`);
  process.exit(0);
}

process.env.GAIA_DISPLAY_BACKEND = "windows";

async function main() {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-windows-local-agent-gui-"));
  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/v1/sessions/local-agent/verify") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ access_token: "windows-gui-smoke-scoped-token" }));
      return;
    }

    res.statusCode = 404;
    res.end();
  });

  const wss = new WebSocketServer({ server, path: "/local-agent" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Unexpected smoke server address");
  }

  const backendApiUrl = `http://127.0.0.1:${address.port}/api/v1`;
  const backendWsUrl = `ws://127.0.0.1:${address.port}/local-agent`;

  let hello: any;
  const responses = new Map<string, SmokeActionResponse>();
  const done = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error("Timed out waiting for Windows GUI local-agent smoke responses"));
    }, 30_000);

    wss.once("connection", (socket) => {
      socket.on("message", (message) => {
        const parsed = JSON.parse(message.toString());

        if (parsed.type === "local_agent_hello") {
          hello = parsed.payload;
          socket.send(JSON.stringify({
            type: "local_agent_device_registered",
            payload: { deviceId: "windows-gui-smoke-device" },
          }));

          setTimeout(() => socket.send(JSON.stringify({
            id: "display",
            action: "gui_display_info",
            payload: {},
          })), 50);

          setTimeout(() => socket.send(JSON.stringify({
            id: "screenshot",
            action: "local_agent_take_screenshot",
            payload: { mode: "display" },
          })), 100);
          return;
        }

        if (parsed.type === "local_agent_heartbeat" || typeof parsed.id !== "string") {
          return;
        }

        responses.set(parsed.id, parsed);
        if (responses.has("display") && responses.has("screenshot")) {
          clearTimeout(timeout);
          resolve();
        }
      });

      socket.on("error", reject);
    });
  });

  const runtime = await startLocalAgent({
    sessionId: "windows-gui-smoke-session",
    backendApiUrl,
    backendWsUrl,
    apiAccessKey: "windows-gui-smoke-user-token",
    rootDir,
  });

  try {
    await done;

    assertHello(hello);
    assertDisplayInfo(responses.get("display"));
    assertScreenshot(responses.get("screenshot"));

    const display = responses.get("display")!;
    const screenshot = responses.get("screenshot")!;
    console.log(JSON.stringify({
      rootDir,
      supportedGuiActions: hello.supportedActions.filter((action: string) => (
        action.startsWith("gui_") || action.startsWith("local_agent_take_screenshot") || action.startsWith("local_agent_get_display_info")
      )),
      guiDescriptors: hello.actionDescriptors
        ?.filter((descriptor: { capability?: string }) => descriptor.capability === "gui")
        .map((descriptor: { action: string, label: string, kind: string }) => ({
          action: descriptor.action,
          label: descriptor.label,
          kind: descriptor.kind,
        })),
      display: {
        success: display.success,
        displayCount: display.payload?.displays?.length,
        width: display.payload?.width,
        height: display.payload?.height,
      },
      screenshot: {
        success: screenshot.success,
        displayCount: screenshot.payload?.displays?.length,
        width: screenshot.payload?.screenshots?.[0]?.width,
        height: screenshot.payload?.screenshots?.[0]?.height,
        imageLength: typeof screenshot.payload?.image === "string" ? screenshot.payload.image.length : undefined,
      },
    }, null, 2));

    console.log("Windows GUI local-agent smoke test passed");
  } finally {
    runtime.stop();
    await new Promise((resolve) => setTimeout(resolve, 100));
    for (const client of wss.clients) client.close();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function assertHello(hello: any): void {
  if (!hello || !Array.isArray(hello.supportedActions)) {
    throw new Error(`Smoke hello payload was not valid: ${JSON.stringify(hello)}`);
  }

  const required = [
    "gui_display_info",
    "gui_screenshot",
    "local_agent_get_display_info",
    "local_agent_take_screenshot",
  ];

  for (const action of required) {
    if (!hello.supportedActions.includes(action)) {
      throw new Error(`Smoke hello did not advertise ${action}: ${JSON.stringify(hello.supportedActions)}`);
    }
  }

  if (!Array.isArray(hello.actionDescriptors)) {
    throw new Error(`Smoke hello did not include action descriptors: ${JSON.stringify(hello)}`);
  }

  for (const action of required) {
    const descriptor = hello.actionDescriptors.find((entry: any) => entry.action === action);
    if (!descriptor || descriptor.capability !== "gui" || typeof descriptor.label !== "string") {
      throw new Error(`Smoke hello did not include a GUI descriptor for ${action}: ${JSON.stringify(hello.actionDescriptors)}`);
    }
  }
}

function assertDisplayInfo(response?: SmokeActionResponse): void {
  if (response?.success !== true) {
    throw new Error(`Smoke gui_display_info failed: ${JSON.stringify(response)}`);
  }

  if (!Array.isArray(response.payload?.displays) || response.payload.displays.length < 1) {
    throw new Error(`Smoke gui_display_info did not return displays: ${JSON.stringify(response)}`);
  }
}

function assertScreenshot(response?: SmokeActionResponse): void {
  if (response?.success !== true) {
    throw new Error(`Smoke local_agent_take_screenshot failed: ${JSON.stringify(response)}`);
  }

  if (typeof response.payload?.image !== "string" || response.payload.image.length < 1000) {
    throw new Error(`Smoke local_agent_take_screenshot did not return an image payload: ${JSON.stringify(response)}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
