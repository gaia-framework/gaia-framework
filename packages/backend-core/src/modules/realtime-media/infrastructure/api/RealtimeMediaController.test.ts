import { expect } from "chai";
import nodeMocksHttp from "node-mocks-http";
import sinon from "sinon";
import { RealtimeMediaController } from "./RealtimeMediaController.js";

describe("RealtimeMediaController", () => {
  it("returns only public session, recording, and analysis fields", async () => {
    const now = new Date();
    const service = {
      getSession: sinon.stub().resolves({
        id: "session-1", userId: "user-1", deviceId: "device-1", sourceId: "camera", profileId: "720p15",
        transport: "mqtt", state: "live", revision: 2, controlRevision: 7, provider: "livekit",
        providerRoomId: "private-room", providerIngressId: "private-ingress", providerParticipantId: "private-participant",
        activeSourceKey: "device-1:camera", idempotencyKey: "private-idempotency", leaseExpiresAt: now,
        maximumEndsAt: now, createdAt: now, updatedAt: now,
      }),
      getRecording: sinon.stub().resolves({
        id: "recording-1", userId: "user-1", sessionId: "session-1", state: "finalizing", revision: 3,
        providerEgressId: "private-egress", providerCleanupPending: true, stagingObjectKey: "private-object",
        mediaId: null, activeSessionKey: "session-1", interrupted: false, expiresAt: now, createdAt: now, updatedAt: now,
      }),
      getAnalysis: sinon.stub().resolves({
        id: "analysis-1", userId: "user-1", sessionId: "session-1", state: "running", prompt: "Describe",
        frameCount: 1, retainEvidence: false, conversationId: "conversation-1", ephemeralMediaIds: ["private-media"], runId: "run-1",
        activeSessionKey: "session-1", idempotencyKey: "private-analysis-key", createdAt: now, updatedAt: now,
      }),
    };
    const controller = new RealtimeMediaController(service as never);

    const session = await invoke(controller.getSession, { id: "session-1" });
    const recording = await invoke(controller.getRecording, { id: "recording-1" });
    const analysis = await invoke(controller.getAnalysis, { id: "analysis-1" });

    expect(session).not.to.include.keys("controlRevision", "providerRoomId", "providerIngressId", "providerParticipantId", "activeSourceKey", "idempotencyKey");
    expect(recording).not.to.include.keys("providerEgressId", "providerCleanupPending", "stagingObjectKey", "activeSessionKey");
    expect(analysis).to.include({ conversationId: "conversation-1", runId: "run-1" });
    expect(analysis).not.to.include.keys("ephemeralMediaIds", "activeSessionKey", "idempotencyKey");
  });

  it("prevents dynamic realtime media state from being cached", async () => {
    const controller = new RealtimeMediaController({
      capabilities: sinon.stub().resolves({ enabled: true, ready: true, provider: "livekit", visionEnabled: false }),
    } as never);
    const request = nodeMocksHttp.createRequest({ userId: "user-1" });
    const response = nodeMocksHttp.createResponse();

    await controller.capabilities(request as never, response as never);

    expect(response.getHeader("Cache-Control")).to.equal("private, no-store");
  });

  it("forwards a bounded recording duration", async () => {
    const now = new Date();
    const startRecording = sinon.stub().resolves({
      id: "recording-1", userId: "user-1", sessionId: "session-1", state: "recording", revision: 1,
      providerCleanupPending: false, interrupted: false, expiresAt: now, createdAt: now, updatedAt: now,
    });
    const controller = new RealtimeMediaController({ startRecording } as never);
    const request = nodeMocksHttp.createRequest({
      userId: "user-1",
      params: { id: "session-1" },
      body: { durationSeconds: 20 },
    });
    const response = nodeMocksHttp.createResponse();

    await controller.startRecording(request as never, response as never);

    expect(response.statusCode).to.equal(201);
    sinon.assert.calledOnceWithExactly(startRecording, "user-1", "session-1", { durationSeconds: 20 });
  });
});

async function invoke(
  handler: (request: never, response: never) => Promise<unknown>,
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const request = nodeMocksHttp.createRequest({ userId: "user-1", params });
  const response = nodeMocksHttp.createResponse();
  await handler(request as never, response as never);
  expect(response.statusCode).to.equal(200);
  return response._getJSONData() as Record<string, unknown>;
}
