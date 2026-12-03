import { expect } from "chai";
import sinon from "sinon";
import type { RealtimeMediaRecording } from "../../domain/entities/RealtimeMedia.js";
import { parseFfprobeMp4Metadata, RealtimeMediaRecordingFinalizer } from "./RealtimeMediaRecordingFinalizer.js";

describe("RealtimeMediaRecordingFinalizer", () => {
  it("counts only recordings that actually reach the completion path", async () => {
    const recording = finalizingRecording("recording-complete", "media-1");
    recording.providerCleanupPending = false;
    const missing = finalizingRecording("recording-missing");
    missing.providerCleanupPending = false;
    const repository = {
      listFinalizingRecordings: sinon.stub().resolves([
        missing,
        recording,
      ]),
      findRecordingById: sinon.stub(),
      updateRecording: sinon.stub().resolves(true),
    };
    repository.findRecordingById.onCall(0).resolves(null);
    repository.findRecordingById.onCall(1).resolves(recording);
    repository.findRecordingById.onCall(2).resolves(recording);
    const staging = { downloadToFile: sinon.stub(), delete: sinon.stub().resolves() };
    const media = {
      stageConnectedDeviceMediaFile: sinon.stub(),
      publishStagedConnectedDeviceMedia: sinon.stub().resolves(),
      discardStagedConnectedDeviceMedia: sinon.stub(),
    };
    const finalizer = new RealtimeMediaRecordingFinalizer(
      repository as never,
      { stopRecording: sinon.stub().resolves({ status: "stop_requested" }) } as never,
      staging as never,
      media as never,
      { getOptionalNumber: sinon.stub(), getOptionalString: sinon.stub() } as never,
      { warn: sinon.stub() } as never,
    );

    expect(await finalizer.finalizePending()).to.equal(1);
    sinon.assert.calledOnce(media.publishStagedConnectedDeviceMedia);
    sinon.assert.calledOnce(staging.delete);
  });

  it("does not stop a provider job when finalization already observed its terminal event", async () => {
    const recording = finalizingRecording("recording-provider-complete", "media-1");
    recording.providerCleanupPending = false;
    const repository = {
      listFinalizingRecordings: sinon.stub().resolves([recording]),
      findRecordingById: sinon.stub().resolves(recording),
      updateRecording: sinon.stub().resolves(true),
    };
    const stopRecording = sinon.stub();
    const finalizer = new RealtimeMediaRecordingFinalizer(
      repository as never,
      { stopRecording } as never,
      { delete: sinon.stub().resolves() } as never,
      { publishStagedConnectedDeviceMedia: sinon.stub().resolves() } as never,
      {} as never,
      { warn: sinon.stub() } as never,
    );

    expect(await finalizer.finalizePending()).to.equal(1);
    sinon.assert.notCalled(stopRecording);
  });

  it("parses bounded ffprobe metadata without reading media into memory", () => {
    expect(parseFfprobeMp4Metadata(JSON.stringify({
      format: { duration: "12.5", format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
      streams: [{ codec_type: "audio" }, { codec_type: "video", width: 1280, height: 720 }],
    }))).to.deep.equal({ durationSeconds: 12.5, width: 1280, height: 720 });
    expect(() => parseFfprobeMp4Metadata(JSON.stringify({
      format: { duration: "0", format_name: "mp4" },
      streams: [{ codec_type: "video", width: 1280, height: 720 }],
    }))).to.throw("realtime_media_recording_mp4_invalid");
  });

  it("fails an interrupted recording after its bounded staging grace instead of finalizing forever", async () => {
    const recording = finalizingRecording("recording-aborted");
    recording.interrupted = true;
    recording.providerCleanupPending = false;
    recording.failureCode = "provider_egress_aborted";
    recording.updatedAt = new Date(Date.now() - 16_000);
    const repository = {
      listFinalizingRecordings: sinon.stub().resolves([recording]),
      findRecordingById: sinon.stub().resolves(recording),
      updateRecording: sinon.stub().resolves(true),
    };
    const staging = { downloadToFile: sinon.stub().rejects(new Error("missing")), delete: sinon.stub().resolves() };
    const logger = { warn: sinon.stub() };
    const finalizer = new RealtimeMediaRecordingFinalizer(
      repository as never,
      { stopRecording: sinon.stub().resolves({ status: "stop_requested" }) } as never,
      staging as never,
      {} as never,
      { getOptionalNumber: sinon.stub(), getOptionalString: sinon.stub() } as never,
      logger as never,
    );

    expect(await finalizer.finalizePending()).to.equal(0);
    sinon.assert.calledWith(repository.updateRecording, sinon.match({
      state: "failed",
      activeSessionKey: null,
      failureCode: "provider_egress_aborted",
    }), recording.revision);
    sinon.assert.calledOnce(staging.delete);
    sinon.assert.notCalled(logger.warn);
  });

  it("persists an interrupted tombstone when the provider no longer knows the egress", async () => {
    const recording = finalizingRecording("recording-missing-provider");
    const repository = {
      findRecordingById: sinon.stub().resolves(recording),
      updateRecording: sinon.stub().resolves(true),
    };
    const finalizer = new RealtimeMediaRecordingFinalizer(
      repository as never,
      { stopRecording: sinon.stub().resolves({ status: "not_found" }) } as never,
      {} as never,
      {} as never,
      {} as never,
      { warn: sinon.stub() } as never,
    );

    expect(await finalizer.requestProviderStop(recording.id, "egress-missing")).to.equal(true);
    sinon.assert.calledWith(repository.updateRecording, sinon.match({
      interrupted: true,
      providerCleanupPending: false,
      failureCode: "provider_egress_not_found",
    }), recording.revision);
  });

  it("retries provider cleanup after a transient outage even after recording finalization can terminate", async () => {
    const recording = finalizingRecording("recording-cleanup-retry");
    const stopRecording = sinon.stub();
    stopRecording.onFirstCall().rejects(new Error("provider_unavailable"));
    stopRecording.onSecondCall().resolves({ status: "stop_requested" });
    stopRecording.onThirdCall().resolves({ status: "complete" });
    const repository = {
      listRecordingsPendingProviderCleanup: sinon.stub().resolves([recording]),
      findRecordingById: sinon.stub().resolves(recording),
      updateRecording: sinon.stub().resolves(true),
    };
    const logger = { warn: sinon.stub() };
    const finalizer = new RealtimeMediaRecordingFinalizer(
      repository as never,
      { stopRecording } as never,
      {} as never,
      {} as never,
      {} as never,
      logger as never,
    );

    expect(await finalizer.requestProviderStop(recording.id, "egress-1")).to.equal(false);
    expect(await finalizer.cleanupProviderJobs()).to.equal(0);
    sinon.assert.notCalled(repository.updateRecording);
    expect(await finalizer.cleanupProviderJobs()).to.equal(1);
    sinon.assert.calledThrice(stopRecording);
    sinon.assert.calledWith(repository.updateRecording, sinon.match({
      providerCleanupPending: false,
      interrupted: false,
    }), recording.revision);
    sinon.assert.calledOnce(logger.warn);
  });

  it("does not read staging until the provider confirms a terminal egress state", async () => {
    const recording = finalizingRecording("recording-stopping");
    const repository = {
      listFinalizingRecordings: sinon.stub().resolves([recording]),
      findRecordingById: sinon.stub().resolves(recording),
      updateRecording: sinon.stub().resolves(true),
    };
    const staging = { downloadToFile: sinon.stub(), delete: sinon.stub() };
    const finalizer = new RealtimeMediaRecordingFinalizer(
      repository as never,
      { stopRecording: sinon.stub().resolves({ status: "stop_requested" }) } as never,
      staging as never,
      {} as never,
      {} as never,
      { warn: sinon.stub() } as never,
    );

    expect(await finalizer.finalizePending()).to.equal(0);
    sinon.assert.notCalled(staging.downloadToFile);
    sinon.assert.notCalled(repository.updateRecording);
  });

  it("logs a bounded stage category instead of a storage-provider error", async () => {
    const recording = finalizingRecording("recording-storage-error");
    recording.providerCleanupPending = false;
    const repository = {
      listFinalizingRecordings: sinon.stub().resolves([recording]),
      findRecordingById: sinon.stub().resolves(recording),
      findSessionForUser: sinon.stub().resolves({ id: "session-1", deviceId: "device-1" }),
    };
    const logger = { warn: sinon.stub() };
    const finalizer = new RealtimeMediaRecordingFinalizer(
      repository as never,
      {} as never,
      { downloadToFile: sinon.stub().rejects(new Error("secret storage endpoint")) } as never,
      {} as never,
      { getOptionalNumber: sinon.stub(), getOptionalString: sinon.stub() } as never,
      logger as never,
    );

    expect(await finalizer.finalizePending()).to.equal(0);
    sinon.assert.calledWith(logger.warn, "Realtime media recording finalization was deferred", sinon.match({
      category: "realtime_media_recording_staging_download_failed",
    }));
  });
});

function finalizingRecording(id: string, mediaId?: string): RealtimeMediaRecording {
  const now = new Date();
  return {
    id,
    userId: "user-1",
    sessionId: "session-1",
    state: "finalizing",
    revision: 1,
    providerEgressId: "egress-1",
    providerCleanupPending: true,
    stagingObjectKey: `realtime/recordings/${id}.mp4`,
    mediaId,
    activeSessionKey: "session-1",
    interrupted: false,
    expiresAt: new Date(now.getTime() + 60_000),
    createdAt: now,
    updatedAt: now,
  };
}
