import assert from "node:assert/strict";
import test from "node:test";
import { RealtimeMediaClient } from "../src/clients/RealtimeMediaClient.js";
import type { Transport } from "../src/transport/index.js";

test("uses owner-scoped realtime-media detail and viewer endpoints", async () => {
  const requests: Array<{ path: string; method?: string; token?: string; body?: BodyInit | null }> = [];
  const client = new RealtimeMediaClient({
    request: async (path, init, token) => {
      requests.push({ path, method: init.method, token, body: init.body });
      if (path.endsWith("/viewer-grants")) {
        return Response.json({ websocketUrl: "wss://media.example.test", token: "viewer", expiresAt: new Date(120_000).toISOString() });
      }
      if (path.includes("/recordings/")) return Response.json(recording());
      if (path.includes("/analyses/")) return Response.json(analysis());
      return Response.json(session());
    },
  } satisfies Transport);

  await client.getSession("session/one", { token: "owner-token" });
  await client.createViewerGrant("session/one", { token: "owner-token" });
  await client.startRecording("session/one", { durationSeconds: 20 }, { token: "owner-token" });
  await client.getRecording("recording/one", { token: "owner-token" });
  await client.getAnalysis("analysis/one", { token: "owner-token" });

  assert.deepEqual(requests, [
    { path: "/realtime-media/sessions/session%2Fone", method: "GET", token: "owner-token", body: undefined },
    { path: "/realtime-media/sessions/session%2Fone/viewer-grants", method: "POST", token: "owner-token", body: undefined },
    { path: "/realtime-media/sessions/session%2Fone/recordings", method: "POST", token: "owner-token", body: JSON.stringify({ durationSeconds: 20 }) },
    { path: "/realtime-media/recordings/recording%2Fone", method: "GET", token: "owner-token", body: undefined },
    { path: "/realtime-media/analyses/analysis%2Fone", method: "GET", token: "owner-token", body: undefined },
  ]);
});

function session() {
  return {
    id: "session-1", userId: "user-1", deviceId: "device-1", sourceId: "camera", profileId: "720p15",
    transport: "mqtt", state: "live", revision: 1, provider: "livekit", leaseExpiresAt: new Date(60_000).toISOString(),
    maximumEndsAt: new Date(600_000).toISOString(), createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(),
  };
}

function recording() {
  return {
    id: "recording-1", userId: "user-1", sessionId: "session-1", state: "ready", revision: 2, interrupted: false,
    expiresAt: new Date(600_000).toISOString(), createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(),
  };
}

function analysis() {
  return {
    id: "analysis-1", userId: "user-1", sessionId: "session-1", state: "completed", prompt: "Describe activity",
    frameCount: 1, retainEvidence: false, createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(),
  };
}
