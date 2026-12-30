import * as chai from "chai";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ConfigService } from "@gaia-framework/config";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import { AppError } from "../../../../shared/types/errorTypes.js";
import type { Media } from "../../../domain/models/media/Media.js";
import { MediaInUseError, type MediaRepository } from "../../../domain/ports/repositories/media/MediaRepository.js";
import type { ObjectStorageService } from "../../../domain/ports/services/storage/ObjectStorageService.js";
import type { MediaFormatPolicy } from "../../../domain/ports/services/media/MediaFormatPolicy.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { MediaDeliveryService } from "./MediaDeliveryService.js";
import { MediaAppServiceImpl } from "./MediaAppServiceImpl.js";
import type { MediaUploadService } from "./MediaUploadService.js";

chai.use(chaiAsPromised);
const { expect } = chai;

describe("MediaAppServiceImpl", () => {
  const media = (overrides: Partial<Media> = {}): Media => ({
    id: "media-1",
    userId: "user-1",
    type: "image",
    mimeType: "image/png",
    fileName: "media.png",
    bucket: "private",
    key: "users/user-1/media.png",
    contentHash: "hash",
    fileSize: 42,
    origin: "generated",
    metadata: null,
    duration: null,
    resolution: null,
    prompt: "prompt",
    generationModel: "image-model",
    listedAt: new Date("2026-08-09T12:00:00.000Z"),
    status: "ready",
    createdAt: new Date("2026-08-09T12:00:00.000Z"),
    updatedAt: new Date("2026-08-09T12:00:00.000Z"),
    ...overrides,
    referenceState: overrides.referenceState ?? "independent",
    uploadLeaseToken: overrides.uploadLeaseToken ?? null,
    uploadLeaseExpiresAt: overrides.uploadLeaseExpiresAt ?? null,
    uploadAttempts: overrides.uploadAttempts ?? 1,
    lastUploadError: overrides.lastUploadError ?? null,
  });

  let sandbox: sinon.SinonSandbox;
  let logger: sinon.SinonStubbedInstance<LoggerService>;
  let repository: sinon.SinonStubbedInstance<MediaRepository>;
  let storage: sinon.SinonStubbedInstance<ObjectStorageService>;
  let delivery: sinon.SinonStubbedInstance<MediaDeliveryService>;
  let formatPolicy: sinon.SinonStubbedInstance<MediaFormatPolicy>;
  let uploadService: sinon.SinonStubbedInstance<MediaUploadService>;
  let service: MediaAppServiceImpl;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    logger = {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
      debug: sandbox.stub(),
    } as sinon.SinonStubbedInstance<LoggerService>;
    repository = {
      list: sandbox.stub(),
      findById: sandbox.stub(),
      findByIdForUser: sandbox.stub(),
      setListed: sandbox.stub(),
      activateStagedConnectedDeviceMedia: sandbox.stub(),
      claimDeletion: sandbox.stub(),
      completeDeletion: sandbox.stub(),
      findDeletionPending: sandbox.stub(),
      claimOrphanDeletions: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<MediaRepository>;
    storage = {
      getObject: sandbox.stub(),
      deleteObject: sandbox.stub(),
      objectExists: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<ObjectStorageService>;
    delivery = {
      createDeliveryUrl: sandbox.stub().resolves({
        url: "https://delivery.example/media-1",
        expiresAt: new Date("2026-08-09T13:00:00.000Z"),
      }),
    } as sinon.SinonStubbedInstance<MediaDeliveryService>;
    formatPolicy = {
      validate: sandbox.stub().resolves({ mimeType: "image/png", extension: "png" }),
    } as sinon.SinonStubbedInstance<MediaFormatPolicy>;
    uploadService = { store: sandbox.stub() } as sinon.SinonStubbedInstance<MediaUploadService>;
    service = new MediaAppServiceImpl(logger, repository, storage, delivery, formatPolicy, uploadService);
  });

  afterEach(() => sandbox.restore());

  const wav = (): Buffer => {
    const bytes = Buffer.alloc(48);
    bytes.write('RIFF');
    bytes.writeUInt32LE(40, 4);
    bytes.write('WAVE', 8);
    bytes.write('fmt ', 12);
    bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(1, 20);
    bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(24000, 24);
    bytes.writeUInt32LE(48000, 28);
    bytes.writeUInt16LE(2, 32);
    bytes.writeUInt16LE(16, 34);
    bytes.write('data', 36);
    bytes.writeUInt32LE(4, 40);
    bytes.writeInt16LE(1234, 44);

    return bytes;
  };

  it("enforces decoded duration for saved FLAC references without enabling FLAC for other models", async () => {
    const { stdout: flac } = await promisify(execFile)(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-f', 'flac', 'pipe:1',
    ], { encoding: 'buffer', windowsHide: true });
    repository.findByIdForUser.resolves(media({ type: 'audio', mimeType: 'audio/flac', fileSize: flac.length }));
    storage.getObject.resolves(flac);

    const config = sandbox.createStubInstance(ConfigService);
    const duration = config.getOptionalNumber.withArgs('objectStorage.maxAudioDurationSeconds');
    const scoped = new MediaAppServiceImpl(logger, repository, storage, delivery, formatPolicy, uploadService,
      undefined, undefined, config);
    const inspect = (formats?: string[]) =>
      scoped.inspectVideoReferenceClip('media-1', 'user-1', flac.length, undefined, true, formats);

    await expect(inspect()).to.be.rejectedWith(AppError);
    sinon.assert.notCalled(storage.getObject);
    duration.returns(1);
    await expect(inspect(['audio/flac'])).to.be.rejectedWith(AppError, 'Recording exceeds the configured duration limit.');
    duration.returns(2);
    const result = await inspect(['audio/flac']);
    expect(result.duration).to.equal(2);
    expect(result.bytes).to.deep.equal(flac);
  });

  it("inspects owned WAV references using the stored bytes and rejects oversized clips before reading them", async () => {
    const sampleRate = 8000;
    const dataSize = sampleRate * 2 * 3;
    const wav = Buffer.alloc(44 + dataSize);
    wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(sampleRate, 24); wav.writeUInt32LE(sampleRate * 2, 28);
    wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(dataSize, 40);
    repository.findByIdForUser.resolves(media({type:"audio", mimeType:"audio/wav", fileSize:wav.length}));
    storage.getObject.resolves(wav);
    await expect(service.inspectVideoReferenceClip("media-1","user-1",200)).to.be.rejectedWith(AppError);
    expect(storage.getObject.called).to.equal(false);
    const result = await service.inspectVideoReferenceClip("media-1","user-1",wav.length);
    expect(result.duration).to.equal(3);
    expect(result.video).to.be.undefined;
  });

  it('delivers original WAV samples through owned storage and rechecks deletion before returning', async () => {
    const bytes = wav();
    const audio = media({ type: 'audio', mimeType: 'audio/wav', fileSize: bytes.length });
    repository.findByIdForUser.resolves(audio);
    storage.getObject.resolves(bytes);
    const result = await service.downloadAudio('media-1', 'user-1');

    expect(result.bytes).to.equal(bytes);
    expect(result.mimeType).to.equal('audio/wav');
    sinon.assert.calledTwice(repository.findByIdForUser);
    expect(storage.getObject.firstCall.args[1]?.maxBytes).to.equal(14_400_044);
    sinon.assert.notCalled(delivery.createDeliveryUrl);

    repository.findByIdForUser.resetHistory();
    repository.findByIdForUser.onSecondCall().resolves(media({ ...audio, status: 'deletion_pending' }));

    await expect(service.downloadAudio('media-1', 'user-1')).to.be.rejectedWith(AppError);
  });

  it('rejects inaccessible, non-WAV and oversized recording downloads before reading storage', async () => {
    for (const item of [
      null,
      media({ status: 'deletion_pending' }),
      media(),
      media({ type: 'audio', mimeType: 'audio/wav', fileSize: 14_400_045 })
    ]) {
      repository.findByIdForUser.resolves(item);

      await expect(service.downloadAudio('media-1', 'other-owner')).to.be.rejectedWith(AppError);
    }

    sinon.assert.notCalled(storage.getObject);
  });

  it('rejects corrupted WAV lengths and cancelled recording downloads without retrying storage', async () => {
    repository.findByIdForUser.resolves(media({ type: 'audio', mimeType: 'audio/wav', fileSize: 48 }));
    const bytes = wav();
    bytes.writeUInt32LE(100, 4);
    storage.getObject.resolves(bytes);

    await expect(service.downloadAudio('media-1', 'user-1')).to.be.rejectedWith(AppError);

    const abort = new AbortController();
    abort.abort();

    await expect(service.downloadAudio('media-1', 'user-1', abort.signal)).to.be.rejectedWith(AppError);
    sinon.assert.calledOnce(storage.getObject);
  });

  it('bounds concurrent recording downloads and releases capacity after completion', async () => {
    const bytes = wav();
    repository.findByIdForUser.resolves(media({ type: 'audio', mimeType: 'audio/wav', fileSize: bytes.length }));
    let release!: (bytes: Buffer) => void;
    storage.getObject.returns(new Promise(resolve => {
      release = resolve;
    }));
    const pending = Array.from({ length: 4 }, () => service.downloadAudio('media-1', 'user-1'));

    await Promise.resolve();

    await expect(service.downloadAudio('media-1', 'user-1')).to.be.rejectedWith('Too many recording downloads');

    release(bytes);

    await Promise.all(pending);

    await expect(service.downloadAudio('media-1', 'user-1')).to.be.fulfilled;
  });

  it('downloads original owned PNG/JPEG/WebP/GIF bytes without URLs or re-encoding', async () => {
    const bytes = Buffer.from('original-fixture');

    for (const mimeType of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) {
      repository.findByIdForUser.resolves(media({ mimeType, fileSize: bytes.length, fileName: '../bad"name.wrong' }));
      storage.getObject.resolves(bytes);
      formatPolicy.validate.resolves({ mimeType, extension: mimeType.split('/')[1] });
      const result = await service.downloadImage('media-1', 'user-1');

      expect(result.bytes).to.equal(bytes);
      expect(result.mimeType).to.equal(mimeType);
      expect(result.fileName).to.equal(`bad_name.${mimeType === 'image/jpeg' ? 'jpg' : mimeType.split('/')[1]}`);
      expect(storage.getObject.lastCall.args[1]?.maxBytes).to.equal(40 * 1024 * 1024);
    }

    sinon.assert.neverCalledWith(repository.findByIdForUser, 'media-1', undefined);
    sinon.assert.notCalled(delivery.createDeliveryUrl);
  });

  it('rejects original downloads of unsupported image encodings without reading storage', async () => {
    repository.findByIdForUser.resolves(media({ mimeType: 'image/avif' }));

    await expect(service.downloadImage('media-1', 'user-1')).to.be.rejectedWith('This image cannot be downloaded.');
    sinon.assert.notCalled(storage.getObject);
  });

  it('does not read missing, foreign, deleted or oversized media', async () => {
    for (const item of [null, media({ status: 'deletion_pending' }), media({ fileSize: 41 * 1024 * 1024 })]) {
      repository.findByIdForUser.resolves(item);

      await expect(service.downloadImage('media-1', 'other-owner')).to.be.rejectedWith(AppError);
    }

    sinon.assert.notCalled(storage.getObject);
  });

  it('rejects incomplete bytes, mismatched formats and cancellation without retries', async () => {
    repository.findByIdForUser.resolves(media());
    storage.getObject.resolves(Buffer.from('short'));

    await expect(service.downloadImage('media-1', 'user-1')).to.be.rejectedWith(AppError);

    storage.getObject.resolves(Buffer.alloc(42));
    formatPolicy.validate.resolves({ mimeType: 'image/webp', extension: 'webp' });

    await expect(service.downloadImage('media-1', 'user-1')).to.be.rejectedWith(AppError);

    const abort = new AbortController();
    abort.abort();

    await expect(service.downloadImage('media-1', 'user-1', abort.signal)).to.be.rejectedWith(AppError);
    sinon.assert.calledTwice(storage.getObject);
  });

  it('caps concurrent image downloads and releases slots after completion', async () => {
    repository.findByIdForUser.resolves(media({ fileSize: 4 }));
    let release!: (bytes: Buffer) => void;
    storage.getObject.returns(new Promise(resolve => {
      release = resolve;
    }));
    const pending = Array.from({ length: 4 }, () => service.downloadImage('media-1', 'user-1'));

    await Promise.resolve();

    await expect(service.downloadImage('media-1', 'user-1')).to.be.rejectedWith('Too many image downloads');

    release(Buffer.from('test'));

    await Promise.all(pending);

    await expect(service.downloadImage('media-1', 'user-1')).to.be.fulfilled;
  });

  it("lists only library media with pagination and fresh signed URLs", async () => {
    repository.list.resolves({ items: [media()], hasMore: false });

    const result = await service.listMedia("user-1", { type: "image", limit: 20 });

    expect(result.nextCursor).to.be.null;
    expect(result.items).to.have.length(1);
    expect(result.items[0]).to.include({ id: "media-1", signedUrl: "https://delivery.example/media-1" });
    sinon.assert.calledOnceWithMatch(repository.list, {
      userId: "user-1",
      listedOnly: true,
      type: "image",
      limit: 20,
    });
  });

  it("does not expose media owned by another user", async () => {
    repository.findByIdForUser.resolves(null);

    await expect(service.getMedia("media-1", "user-1")).to.be.rejectedWith(AppError);
    sinon.assert.notCalled(delivery.createDeliveryUrl);
  });

  it("unlists media without deleting its object", async () => {
    repository.setListed.resolves(media({ listedAt: null }));

    const result = await service.setLibraryStatus("media-1", "user-1", false);

    expect(result.listedAt).to.be.null;
    sinon.assert.notCalled(storage.deleteObject);
  });

  it("skips a saved frame during cleanup and still reports missing media on explicit deletion", async () => {
    repository.claimDeletion.resolves(null);
    await service.deleteMedia("media-1", "user-1", { unlistedOnly: true });
    sinon.assert.calledOnceWithExactly(repository.claimDeletion, "media-1", "user-1", { unlistedOnly: true });
    await expect(service.deleteMedia("media-1", "user-1")).to.be.rejectedWith("Media was not found.");
    sinon.assert.notCalled(storage.deleteObject);
    sinon.assert.notCalled(repository.completeDeletion);
  });

  it("rejects permanent deletion while durable references exist", async () => {
    repository.claimDeletion.rejects(new MediaInUseError("media-1"));

    await expect(service.deleteMedia("media-1", "user-1"))
      .to.be.rejectedWith("Media is still used by durable content");
    sinon.assert.notCalled(storage.deleteObject);
  });

  it("deletes bytes before completing a deletion claim", async () => {
    repository.claimDeletion.resolves(media({ status: "deletion_pending" }));

    await service.deleteMedia("media-1", "user-1");

    sinon.assert.callOrder(storage.deleteObject, repository.completeDeletion);
    sinon.assert.calledOnceWithExactly(storage.deleteObject, { key: "users/user-1/media.png", bucket: "private" });
  });

  it("leaves a deletion claim pending when object storage is unavailable", async () => {
    repository.claimDeletion.resolves(media({ status: "deletion_pending" }));
    storage.deleteObject.rejects(new Error("disk unavailable"));

    await expect(service.deleteMedia("media-1", "user-1"))
      .to.be.rejectedWith("Media storage is temporarily unavailable");
    sinon.assert.notCalled(repository.completeDeletion);
    sinon.assert.calledOnce(logger.warn);
  });

  it("retries pending object deletion and retains failures for a later pass", async () => {
    repository.findDeletionPending.resolves([
      media({ id: "media-1", status: "deletion_pending" }),
      media({ id: "media-2", key: "users/user-1/media-2.png", status: "deletion_pending" }),
    ]);
    storage.deleteObject.onSecondCall().rejects(new Error("storage unavailable"));

    const result = await service.retryPendingDeletions({ limit: 10 });

    expect(result).to.deep.equal({ attempted: 2, deleted: 1, deferred: 1 });
    sinon.assert.calledOnceWithExactly(repository.completeDeletion, "media-1");
    sinon.assert.calledOnce(logger.warn);
  });

  it("registers connected-device captures through the shared upload lifecycle", async () => {
    const connected = media({ origin: "connected_device", prompt: null, generationModel: null });
    uploadService.store.resolves(connected);

    const result = await service.ingestConnectedDeviceMedia({
      userId: "user-1",
      deviceId: "device-1",
      sessionId: "session-1",
      connectionId: "connection-1",
      buffer: Buffer.from([1, 2, 3]),
      mimeType: "image/png",
      fileSize: 3,
      source: "camera",
      eventType: "camera.capture",
      reason: "requested",
      metadata: {},
    });

    expect(result.mediaId).to.equal("media-1");
    expect(result.media.signedUrl).to.equal("https://delivery.example/media-1");
    sinon.assert.calledOnceWithMatch(uploadService.store, {
      userId: "user-1",
      origin: "connected_device",
      referenceState: "independent",
    });
  });

  it("publishes transient tool output without listing it in the Media Library", async () => {
    repository.activateStagedConnectedDeviceMedia.resolves(media({
      origin: "tool_output",
      referenceState: "referenced",
      listedAt: null,
    }));

    const result = await service.publishStagedConnectedDeviceMedia("media-1", "user-1", { listed: false });

    expect(result.media.listedAt).to.be.null;
    sinon.assert.calledOnceWithExactly(repository.activateStagedConnectedDeviceMedia, "media-1", "user-1", false);
    sinon.assert.notCalled(repository.setListed);
  });

  it("deletes claimed orphan objects and leaves unavailable storage claims pending", async () => {
    repository.claimOrphanDeletions.onFirstCall().resolves([
      { media: media({ id: "media-1", status: "deletion_pending" }), reason: "abandoned_upload" },
      {
        media: media({ id: "media-2", key: "users/user-1/media-2.png", status: "deletion_pending" }),
        reason: "unreferenced_ready"
      },
    ]);
    storage.deleteObject.onSecondCall().rejects(new Error("storage unavailable"));

    const result = await service.cleanupOrphanMedia({
      olderThan: new Date("2026-08-08T00:00:00.000Z"),
      batchSize: 10,
      maxBatches: 2,
    });

    expect(result).to.deep.equal({ claimed: 2, deleted: 1, deferred: 1 });
    sinon.assert.calledOnceWithExactly(repository.completeDeletion, "media-1");
    sinon.assert.calledOnce(logger.warn);
  });

  it("stops orphan cleanup before claiming when cancellation is requested", async () => {
    const abortController = new AbortController();
    abortController.abort();

    await expect(service.cleanupOrphanMedia({
      olderThan: new Date(),
      batchSize: 10,
      maxBatches: 2,
      abortSignal: abortController.signal,
    })).to.be.rejectedWith("This operation was aborted");
    sinon.assert.notCalled(repository.claimOrphanDeletions);
  });
});
