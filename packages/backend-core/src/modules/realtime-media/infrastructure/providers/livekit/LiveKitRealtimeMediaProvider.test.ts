import { expect } from "chai";
import { EgressStatus, ImageFileSuffix } from "livekit-server-sdk";
import sinon from "sinon";
import { createRecordingEncodingOptions, isLiveKitPublisherReady, isTerminalLiveKitEgressStatus, isTerminalLiveKitIngressStatus, normalizeLiveKitEgressStatus, scaleFrameDimensions } from "./LiveKitRealtimeMediaProvider.js";
import { LiveKitRealtimeMediaProvider } from "./LiveKitRealtimeMediaProvider.js";

describe("LiveKitRealtimeMediaProvider", () => {
  it("normalizes provider egress terminal states at the adapter boundary", () => {
    expect(normalizeLiveKitEgressStatus(3)).to.equal("complete");
    expect(normalizeLiveKitEgressStatus(4)).to.equal("failed");
    expect(normalizeLiveKitEgressStatus(5)).to.equal("aborted");
    expect(normalizeLiveKitEgressStatus(6)).to.equal("limit_reached");
    expect(normalizeLiveKitEgressStatus(2)).to.equal("other");
    expect(normalizeLiveKitEgressStatus(undefined)).to.be.undefined;
  });

  it("recognizes only terminal LiveKit egress statuses", () => {
    expect(isTerminalLiveKitEgressStatus(2)).to.equal(false);
    expect(isTerminalLiveKitEgressStatus(3)).to.equal(true);
    expect(isTerminalLiveKitEgressStatus(6)).to.equal(true);
    expect(isTerminalLiveKitEgressStatus(7)).to.equal(false);
  });

  it("requires both publishing ingress state and an active participant track", () => {
    expect(isLiveKitPublisherReady({ tracks: [{ muted: false }] }, { state: { status: 2 } })).to.equal(true);
    expect(isLiveKitPublisherReady({ tracks: [] }, { state: { status: 2 } })).to.equal(false);
    expect(isLiveKitPublisherReady({ tracks: [{ muted: false }] }, { state: { status: 1 } })).to.equal(false);
    expect(isLiveKitPublisherReady({ tracks: [{ muted: true }] }, { state: { status: 2 } })).to.equal(false);
  });

  it("recognizes inactive and terminal ingress states before deletion", () => {
    expect(isTerminalLiveKitIngressStatus(0)).to.equal(true);
    expect(isTerminalLiveKitIngressStatus(3)).to.equal(true);
    expect(isTerminalLiveKitIngressStatus(4)).to.equal(true);
    expect(isTerminalLiveKitIngressStatus(2)).to.equal(false);
    expect(isTerminalLiveKitIngressStatus(undefined)).to.equal(false);
  });

  it("does not misclassify an unavailable provider as a disconnected publisher", async () => {
    const provider = createProvider({});
    (provider as unknown as { api: { room: { getParticipant: sinon.SinonStub }; ingress: { listIngress: sinon.SinonStub } } }).api = {
      room: { getParticipant: sinon.stub().rejects(new Error("temporary provider failure")) },
      ingress: { listIngress: sinon.stub().resolves([]) },
    };

    let thrown: unknown;
    try {
      await provider.reconcileSession({
        roomId: "room-1",
        ingressId: "ingress-1",
        participantId: "publisher-1",
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).to.be.an("error").with.property("message", "temporary provider failure");
  });

  it("disables redundant provider manifests for canonical GAIA recordings", async () => {
    const startParticipantEgress = sinon.stub().resolves({ egressId: "egress-1" });
    const provider = createProvider({ startParticipantEgress });

    await provider.startRecording({
      roomId: "room-1",
      participantId: "publisher-1",
      recordingId: "recording-1",
      objectKey: "realtime/user/session/recording.mp4",
      sourceWidth: 640,
      sourceHeight: 480,
      framesPerSecond: 58,
      bitrateBps: 4_000_000,
    });

    expect(startParticipantEgress.firstCall.args[2].file.disableManifest).to.equal(true);
    expect(startParticipantEgress.firstCall.args[3].encodingOptions).to.include({
      width: 640,
      height: 480,
      framerate: 58,
      videoBitrate: 4_000,
      keyFrameInterval: 1,
    });
    expect(startParticipantEgress.firstCall.args[3].webhooks[0]).to.include({
      url: "https://gaia.invalid/webhook",
      signingKey: "test-api-key",
    });
    expect(startParticipantEgress.firstCall.args[2].file.output).to.deep.include({ case: "s3" });
    expect(startParticipantEgress.firstCall.args[2].file.output.value).to.include({
      bucket: "test-bucket",
      endpoint: "https://staging.invalid",
      forcePathStyle: true,
    });
  });

  it("maps Azure staging to LiveKit's native Azure upload contract", async () => {
    const startParticipantEgress = sinon.stub().resolves({ egressId: "egress-1" });
    const provider = createProvider({ startParticipantEgress }, {
      "realtimeMedia.stagingProvider": "azure",
      "realtimeMedia.staging.accountName": "gaiarealtimemedia",
      "realtimeMedia.staging.accountKey": "test-account-key",
      "realtimeMedia.staging.bucketOrContainer": "gaia-realtime-media",
    });

    await provider.startRecording({
      roomId: "room-1",
      participantId: "publisher-1",
      recordingId: "recording-1",
      objectKey: "realtime/user/session/recording.mp4",
      sourceWidth: 1_280,
      sourceHeight: 720,
      framesPerSecond: 15,
      bitrateBps: 4_000_000,
    });

    expect(startParticipantEgress.firstCall.args[2].file.output).to.deep.include({ case: "azure" });
    expect(startParticipantEgress.firstCall.args[2].file.output.value).to.include({
      accountName: "gaiarealtimemedia",
      accountKey: "test-account-key",
      containerName: "gaia-realtime-media",
    });
    expect(startParticipantEgress.firstCall.args[2].file.output.value).not.to.have.property("endpoint");
  });

  it("closes the room and waits for ingress inactivity before deleting ingress", async () => {
    const provider = createProvider({});
    const deleteRoom = sinon.stub().resolves();
    const listIngress = sinon.stub().resolves([{ state: { status: 0 } }]);
    const deleteIngress = sinon.stub().resolves();
    (provider as unknown as { api: { room: Record<string, sinon.SinonStub>; ingress: Record<string, sinon.SinonStub> } }).api = {
      room: { deleteRoom },
      ingress: { listIngress, deleteIngress },
    };

    await provider.deleteSession({ roomId: "room-1", ingressId: "ingress-1" });

    sinon.assert.callOrder(deleteRoom, listIngress, deleteIngress);
    sinon.assert.calledOnceWithExactly(deleteRoom, "room-1");
    sinon.assert.calledOnceWithExactly(deleteIngress, "ingress-1");
  });

  it("waits for terminal frame egress before allowing staging cleanup", async () => {
    const stopEgress = sinon.stub().resolves();
    const listEgress = sinon.stub().resolves([{ egressId: "egress-1", status: 3 }]);
    const provider = createProvider({ stopEgress, listEgress });

    await provider.stopEgress("egress-1");

    sinon.assert.calledOnceWithExactly(stopEgress, "egress-1");
    sinon.assert.calledOnceWithExactly(listEgress, { egressId: "egress-1" });
  });

  it("warms the image decoder only after frame egress becomes active", async () => {
    const startParticipantEgress = sinon.stub().resolves({ egressId: "egress-1" });
    const stopEgress = sinon.stub().resolves();
    const listEgress = sinon.stub();
    listEgress.onFirstCall().resolves([{ egressId: "egress-1", status: EgressStatus.EGRESS_STARTING }]);
    listEgress.onSecondCall().resolves([{ egressId: "egress-1", status: EgressStatus.EGRESS_ACTIVE }]);
    listEgress.onThirdCall().resolves([{ egressId: "egress-1", status: EgressStatus.EGRESS_COMPLETE }]);
    const provider = createProvider({ startParticipantEgress, stopEgress, listEgress });
    const wait = sinon.stub(provider as unknown as { wait(milliseconds: number): Promise<void> }, "wait").resolves();

    expect(await provider.captureFrame({
      roomId: "room-1",
      participantId: "publisher-1",
      captureId: "capture-1",
      sourceWidth: 640,
      sourceHeight: 480,
    })).to.deep.equal({
      egressId: "egress-1",
      objectKey: "realtime/captures/capture-1.jpeg",
    });
    const images = startParticipantEgress.firstCall.args[2].images;
    expect(images.captureInterval).to.equal(1);
    expect(images.width).to.equal(640);
    expect(images.height).to.equal(480);
    expect(images.filenameSuffix).to.equal(ImageFileSuffix.IMAGE_SUFFIX_NONE_OVERWRITE);
    expect(startParticipantEgress.firstCall.args[3].encodingOptions).to.include({ width: 640, height: 480 });
    sinon.assert.calledTwice(wait);
    sinon.assert.calledWithExactly(wait.firstCall, 250);
    sinon.assert.calledWithExactly(wait.secondCall, 3_000);
    sinon.assert.callCount(listEgress, 3);
    sinon.assert.calledOnceWithExactly(stopEgress, "egress-1");
  });

  it("preserves frame aspect ratio without upscaling", () => {
    expect(scaleFrameDimensions(640, 480)).to.deep.equal({ width: 640, height: 480 });
    expect(scaleFrameDimensions(1_280, 720)).to.deep.equal({ width: 1_024, height: 576 });
    expect(scaleFrameDimensions(1_920, 1_080)).to.deep.equal({ width: 1_024, height: 576 });
    expect(scaleFrameDimensions(undefined, undefined)).to.deep.equal({});
  });

  it("falls back to the provider recording preset when profile dimensions are incomplete", () => {
    expect(createRecordingEncodingOptions({ sourceWidth: 640, sourceHeight: 480 })).to.be.undefined;
  });
});

function createProvider(
  egress: Record<string, sinon.SinonStub>,
  overrides: Record<string, string> = {},
): LiveKitRealtimeMediaProvider {
  const values: Record<string, string> = {
    "realtimeMedia.apiKey": "test-api-key",
    "realtimeMedia.apiSecret": "test-api-secret",
    "realtimeMedia.apiUrl": "https://livekit.invalid",
    "realtimeMedia.websocketUrl": "wss://livekit.invalid",
    "realtimeMedia.webhookPublicUrl": "https://gaia.invalid/webhook",
    "realtimeMedia.stagingProvider": "s3",
    "realtimeMedia.staging.accessKey": "test-access-key",
    "realtimeMedia.staging.secretKey": "test-secret-key",
    "realtimeMedia.staging.bucketOrContainer": "test-bucket",
    "realtimeMedia.staging.region": "us-east-1",
    "realtimeMedia.staging.endpoint": "https://staging.invalid",
    ...overrides,
  };
  const provider = new LiveKitRealtimeMediaProvider({
    getString: sinon.stub().callsFake((key: string) => values[key]),
    getOptionalBoolean: sinon.stub().returns(true),
    getOptionalNumber: sinon.stub().returns(undefined),
  } as never, { warn: sinon.stub() } as never);
  (provider as unknown as { api: { egress: Record<string, sinon.SinonStub> } }).api = { egress };
  return provider;
}
