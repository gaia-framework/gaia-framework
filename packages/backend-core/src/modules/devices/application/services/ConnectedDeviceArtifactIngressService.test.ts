import { createHash } from "node:crypto";
import { expect } from "chai";
import sinon from "sinon";
import { ConnectedDeviceArtifactIngressService } from "./ConnectedDeviceArtifactIngressService.js";

describe("ConnectedDeviceArtifactIngressService", () => {
  const transferId = "artifact-transfer-1";
  const commandId = "10000000-0000-4000-8000-000000000002";
  const bytes = Buffer.from("camera-bytes");
  const artifactHash = createHash("sha256").update(bytes).digest("hex");
  const chunkHash = artifactHash;
  const context = {
    userId: "user-1",
    deviceId: "device-1",
    sessionId: "session-1",
    connectionId: "connection-1",
    transport: "mqtt" as const,
  };

  function fixture() {
    let transfer: any;
    const chunk = {
      transferId,
      sequence: 0,
      offset: 0,
      byteCount: bytes.length,
      sha256: chunkHash,
      storageBucket: "private",
      storageKey: "staging/chunk-0",
      createdAt: new Date(),
    };
    const artifacts = {
      findTransfer: sinon.stub().callsFake(async () => transfer ?? null),
      countActiveTransfers: sinon.stub().resolves(0),
      createOrGetTransfer: sinon.stub().callsFake(async (created: any) => {
        transfer = created;
        return { state: "created", transfer };
      }),
      findChunk: sinon.stub().resolves(chunk),
      recordChunk: sinon.stub().callsFake(async () => {
        transfer = { ...transfer, nextSequence: 1, receivedBytes: bytes.length };
        return { state: "accepted", transfer, chunk };
      }),
      listChunks: sinon.stub().resolves([chunk]),
      deleteChunks: sinon.stub().resolves(1),
      claimCompletion: sinon.stub().callsFake(async () => ({ ...transfer, status: "committing" })),
      releaseCompletion: sinon.stub().resolves(null),
      recordStagedMedia: sinon.stub().callsFake(async (_id: string, mediaId: string) => {
        transfer = { ...transfer, status: "committing", stagedMediaId: mediaId };
        return transfer;
      }),
      clearStagedMedia: sinon.stub().callsFake(async (_id: string, mediaId: string) => {
        if (transfer?.stagedMediaId !== mediaId) return false;
        transfer = { ...transfer, stagedMediaId: null };
        return true;
      }),
      markCommitted: sinon.stub().callsFake(async (_id: string, mediaId: string, completedAt: Date) => ({
        ...transfer,
        status: "committed",
        mediaId,
        completedAt,
      })),
      markMediaPublished: sinon.stub().callsFake(async (_id: string, mediaPublishedAt: Date) => {
        transfer = { ...transfer, mediaPublishedAt };
        return transfer;
      }),
      markTerminal: sinon.stub().callsFake(async (_id: string, status: string, lastError: string | null, completedAt: Date) => {
        transfer = { ...transfer, status, lastError, completedAt };
        return transfer;
      }),
      listExpired: sinon.stub().resolves([]),
      listCleanupCandidates: sinon.stub().resolves([]),
      listCancelableForParent: sinon.stub().callsFake(async () => transfer ? [transfer] : []),
    };
    const devices = {
      findDeviceByGlobalId: sinon.stub().resolves({ id: "device-1", userId: "user-1", status: "online", transport: "mqtt" }),
      findConnectionBySessionId: sinon.stub().resolves({ id: "connection-1", userId: "user-1", deviceId: "device-1", status: "connected", transport: "mqtt" }),
      findCommandById: sinon.stub().resolves({
        id: commandId,
        userId: "user-1",
        deviceId: "device-1",
        status: "received",
        expiresAt: new Date(Date.now() + 30_000),
      }),
      findEventById: sinon.stub().resolves(null),
      findEventBySourceId: sinon.stub().resolves(null),
      attachMediaToEvent: sinon.stub().resolves(null),
    };
    const storage = {
      resolveObjectLocation: sinon.stub().returns({ bucket: "private", key: "staging/chunk-0" }),
      ensureObject: sinon.stub().resolves(),
      getObject: sinon.stub().resolves(bytes),
      deleteObject: sinon.stub().resolves(),
    };
    const media = {
      stageConnectedDeviceMedia: sinon.stub().resolves({
        mediaId: "media-1",
        media: {},
        mimeType: "image/jpeg",
        fileSize: bytes.length,
      }),
      publishStagedConnectedDeviceMedia: sinon.stub().resolves({
        mediaId: "media-1",
        media: {},
        mimeType: "image/jpeg",
        fileSize: bytes.length,
      }),
      discardStagedConnectedDeviceMedia: sinon.stub().resolves(),
    };
    const config = {
      getOptionalNumber: sinon.stub().callsFake((key: string) => ({
        "connectedDevices.media.maxImageBytes": 5 * 1024 * 1024,
        "connectedDevices.artifacts.chunkBytes": 128 * 1024,
        "connectedDevices.artifacts.transferTtlSeconds": 600,
        "connectedDevices.artifacts.maximumConcurrentPerDevice": 2,
      })[key]),
    };
    const logger = { warn: sinon.stub() };
    const service = new ConnectedDeviceArtifactIngressService(
      artifacts as never,
      devices as never,
      storage as never,
      media as never,
      config as never,
      logger as never,
    );
    return { service, artifacts, devices, storage, media, getTransfer: () => transfer };
  }

  it("accepts, deduplicates, commits, and cleans a transport-neutral artifact", async () => {
    const { service, artifacts, storage, media, getTransfer } = fixture();
    const started = await service.start({
      ...context,
      transferId,
      purpose: "camera_snapshot",
      contentType: "image/jpeg",
      size: bytes.length,
      sha256: artifactHash,
      parent: { type: "command", id: commandId },
    });
    expect(started.status).to.equal("accept");

    const accepted = await service.acceptChunk({
      ...context,
      transferId,
      sequence: 0,
      offset: 0,
      sha256: chunkHash,
      bytes,
    });
    expect(accepted).to.deep.include({ status: "chunk_ack", nextSequence: 1, receivedBytes: bytes.length });

    const duplicate = await service.acceptChunk({
      ...context,
      transferId,
      sequence: 0,
      offset: 0,
      sha256: chunkHash,
      bytes,
    });
    expect(duplicate).to.deep.include({ status: "chunk_ack", nextSequence: 1, receivedBytes: bytes.length });
    sinon.assert.calledOnce(storage.ensureObject);
    sinon.assert.calledOnce(artifacts.recordChunk);

    const conflictingBytes = Buffer.from("different");
    const conflict = await service.acceptChunk({
      ...context,
      transferId,
      sequence: 0,
      offset: 0,
      sha256: createHash("sha256").update(conflictingBytes).digest("hex"),
      bytes: conflictingBytes,
    });
    expect(conflict).to.deep.equal({ status: "rejected", reason: "artifact_chunk_conflict" });

    expect(getTransfer().receivedBytes).to.equal(bytes.length);
    expect(await service.complete({ ...context, transferId })).to.deep.equal({
      status: "committed",
      mediaId: "media-1",
      contentType: "image/jpeg",
      size: bytes.length,
    });
    sinon.assert.calledOnce(media.stageConnectedDeviceMedia);
    expect(media.stageConnectedDeviceMedia.firstCall.args[0].buffer).to.deep.equal(bytes);
    sinon.assert.calledOnce(media.publishStagedConnectedDeviceMedia);
    sinon.assert.calledOnce(artifacts.markCommitted);
    sinon.assert.calledOnce(storage.deleteObject);
    sinon.assert.calledOnce(artifacts.deleteChunks);
  });

  it("rejects a completed transfer whose assembled content hash differs", async () => {
    const { service, artifacts } = fixture();
    await service.start({
      ...context,
      transferId,
      purpose: "camera_snapshot",
      contentType: "image/jpeg",
      size: bytes.length,
      sha256: "0".repeat(64),
      parent: { type: "command", id: commandId },
    });
    await service.acceptChunk({ ...context, transferId, sequence: 0, offset: 0, sha256: chunkHash, bytes });

    expect(await service.complete({ ...context, transferId })).to.deep.equal({
      status: "rejected",
      reason: "artifact_content_hash_mismatch",
    });
    sinon.assert.calledWith(artifacts.markTerminal, transferId, "rejected", "artifact_content_hash_mismatch");
  });

  it("keeps a duplicate completion request nonterminal while another worker commits", async () => {
    const { service, artifacts, getTransfer } = fixture();
    await service.start({
      ...context,
      transferId,
      purpose: "camera_snapshot",
      contentType: "image/jpeg",
      size: bytes.length,
      sha256: artifactHash,
      parent: { type: "command", id: commandId },
    });
    await service.acceptChunk({ ...context, transferId, sequence: 0, offset: 0, sha256: chunkHash, bytes });
    const committing = { ...getTransfer(), status: "committing" };
    artifacts.findTransfer.resolves(committing);

    expect(await service.complete({ ...context, transferId })).to.deep.equal({
      status: "resume",
      nextSequence: 1,
      receivedBytes: bytes.length,
      reason: "artifact_commit_pending",
    });
    sinon.assert.notCalled(artifacts.claimCompletion);
  });

  it("bounds a command artifact lifetime to its parent deadline", async () => {
    const { service, devices, getTransfer } = fixture();
    const commandDeadline = new Date(Date.now() + 5_000);
    devices.findCommandById.resolves({
      id: commandId,
      userId: "user-1",
      deviceId: "device-1",
      status: "received",
      expiresAt: commandDeadline,
    });

    expect(await service.start({
      ...context,
      transferId,
      purpose: "camera_snapshot",
      contentType: "image/jpeg",
      size: bytes.length,
      sha256: artifactHash,
      parent: { type: "command", id: commandId },
    })).to.deep.include({ status: "accept" });
    expect(getTransfer().expiresAt.toISOString()).to.equal(commandDeadline.toISOString());
  });

  it("accepts transport-neutral event and artifact identifiers", async () => {
    const { service, devices } = fixture();
    devices.findEventBySourceId.resolves({
      id: "event-record-1",
      userId: "user-1",
      deviceId: "device-1",
      sourceEventId: "event-1",
    });

    expect(await service.start({
      ...context,
      transferId,
      purpose: "camera_snapshot",
      contentType: "image/jpeg",
      size: bytes.length,
      sha256: artifactHash,
      parent: { type: "event", id: "event-1" },
    })).to.deep.include({ status: "accept" });

    expect(await service.acceptChunk({
      ...context,
      transferId,
      sequence: 0,
      offset: 0,
      sha256: chunkHash,
      bytes,
    })).to.deep.include({ status: "chunk_ack" });
  });

  it("rejects an artifact whose command parent is expired or terminal", async () => {
    const { service, devices, artifacts } = fixture();
    devices.findCommandById.resolves({
      id: commandId,
      userId: "user-1",
      deviceId: "device-1",
      status: "completed",
      expiresAt: new Date(Date.now() + 30_000),
    });

    expect(await service.start({
      ...context,
      transferId,
      purpose: "camera_snapshot",
      contentType: "image/jpeg",
      size: bytes.length,
      sha256: artifactHash,
      parent: { type: "command", id: commandId },
    })).to.deep.equal({ status: "rejected", reason: "artifact_parent_invalid" });
    sinon.assert.notCalled(artifacts.createOrGetTransfer);
  });

  it("cancels an owned transfer and cleans its staged chunks", async () => {
    const { service, artifacts, storage } = fixture();
    await service.start({
      ...context,
      transferId,
      purpose: "camera_snapshot",
      contentType: "image/jpeg",
      size: bytes.length,
      sha256: artifactHash,
      parent: { type: "command", id: commandId },
    });

    await service.cancel({ ...context, transferId });

    sinon.assert.calledWith(artifacts.markTerminal, transferId, "canceled", null);
    sinon.assert.calledOnce(artifacts.deleteChunks);
    sinon.assert.calledOnce(storage.deleteObject);
  });

  it("rejects completion and never stages Media after its parent command is canceled", async () => {
    const { service, devices, media } = fixture();
    await service.start({
      ...context,
      transferId,
      purpose: "camera_snapshot",
      contentType: "image/jpeg",
      size: bytes.length,
      sha256: artifactHash,
      parent: { type: "command", id: commandId },
    });
    await service.acceptChunk({ ...context, transferId, sequence: 0, offset: 0, sha256: chunkHash, bytes });
    devices.findCommandById.resolves({
      id: commandId,
      userId: "user-1",
      deviceId: "device-1",
      status: "canceled",
      expiresAt: new Date(Date.now() + 30_000),
    });

    expect(await service.complete({ ...context, transferId })).to.deep.equal({
      status: "rejected",
      reason: "artifact_parent_inactive",
    });
    sinon.assert.notCalled(media.stageConnectedDeviceMedia);
  });

  it("discards hidden Media when command cancellation wins the commit fence", async () => {
    const { service, artifacts, media } = fixture();
    await service.start({
      ...context,
      transferId,
      purpose: "camera_snapshot",
      contentType: "image/jpeg",
      size: bytes.length,
      sha256: artifactHash,
      parent: { type: "command", id: commandId },
    });
    await service.acceptChunk({ ...context, transferId, sequence: 0, offset: 0, sha256: chunkHash, bytes });
    artifacts.markCommitted.resolves(null);

    expect(await service.complete({ ...context, transferId })).to.deep.equal({
      status: "rejected",
      reason: "artifact_parent_inactive",
    });
    sinon.assert.calledOnceWithExactly(media.discardStagedConnectedDeviceMedia, "media-1", "user-1");
    sinon.assert.calledOnceWithExactly(artifacts.clearStagedMedia, transferId, "media-1", sinon.match.date);
    sinon.assert.notCalled(media.publishStagedConnectedDeviceMedia);
  });

  it("publishes a committed hidden Media record idempotently after recovery", async () => {
    const { service, artifacts, media, getTransfer } = fixture();
    await service.start({
      ...context,
      transferId,
      purpose: "camera_snapshot",
      contentType: "image/jpeg",
      size: bytes.length,
      sha256: artifactHash,
      parent: { type: "command", id: commandId },
    });
    const committed = {
      ...getTransfer(),
      status: "committed",
      stagedMediaId: "media-1",
      mediaId: "media-1",
      mediaPublishedAt: null,
    };
    artifacts.findTransfer.resolves(committed);

    expect(await service.complete({ ...context, transferId })).to.deep.equal({
      status: "committed",
      mediaId: "media-1",
      contentType: "image/jpeg",
      size: bytes.length,
    });
    sinon.assert.calledOnce(media.publishStagedConnectedDeviceMedia);
    sinon.assert.calledOnce(artifacts.markMediaPublished);
  });
});
