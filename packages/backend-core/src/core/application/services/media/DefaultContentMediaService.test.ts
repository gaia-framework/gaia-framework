import * as chai from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { ContentMediaStorageError } from "../../../domain/errors/ContentMediaStorageError.js";
import { InvalidMediaFormatError } from "../../../domain/errors/InvalidMediaFormatError.js";
import type { Media } from "../../../domain/models/media/Media.js";
import { MessageMapper } from "../../mappers/messages/MessageMapper.js";
import type { MediaRepository } from "../../../domain/ports/repositories/media/MediaRepository.js";
import type { ObjectStorageService } from "../../../domain/ports/services/storage/ObjectStorageService.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { MediaDeliveryService } from "./MediaDeliveryService.js";
import type { RemoteMediaFetcher } from "../../../domain/ports/services/media/RemoteMediaFetcher.js";
import type { MediaFormatPolicy } from "../../../domain/ports/services/media/MediaFormatPolicy.js";
import { DefaultContentMediaService } from "./DefaultContentMediaService.js";
import type { MediaUploadService } from "./MediaUploadService.js";

chai.use(chaiAsPromised);
const { expect } = chai;

describe("DefaultContentMediaService", () => {
  const context = {
    userId: "user-1",
    conversationId: "conversation-1",
    runId: "run-1",
    scope: "trigger",
  };

  const storedMedia = (overrides: Partial<Media> = {}): Media => ({
    id: "media-1",
    userId: "user-1",
    type: "image",
    mimeType: "image/png",
    fileName: "image.png",
    bucket: "private",
    key: "stored/image.png",
    contentHash: "hash",
    fileSize: 5,
    origin: "uploaded",
    metadata: null,
    duration: null,
    resolution: null,
    prompt: null,
    generationModel: null,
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
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let objectStorage: sinon.SinonStubbedInstance<ObjectStorageService>;
  let mediaRepository: sinon.SinonStubbedInstance<MediaRepository>;
  let deliveryService: sinon.SinonStubbedInstance<MediaDeliveryService>;
  let logger: sinon.SinonStubbedInstance<LoggerService>;
  let remoteMediaFetcher: sinon.SinonStubbedInstance<RemoteMediaFetcher>;
  let mediaFormatPolicy: sinon.SinonStubbedInstance<MediaFormatPolicy>;
  let mediaUploadService: sinon.SinonStubbedInstance<MediaUploadService>;
  let service: DefaultContentMediaService;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    config = sandbox.createStubInstance(ConfigService);
    config.getBoolean.withArgs("objectStorage.enabled").returns(true);
    config.getOptionalNumber.withArgs("objectStorage.maxInputMediaBytes").returns(1024);
    objectStorage = {
      getObject: sandbox.stub().resolves(Buffer.from("image")),
    } as unknown as sinon.SinonStubbedInstance<ObjectStorageService>;
    mediaRepository = {
      findById: sandbox.stub().resolves(storedMedia()),
      findByIds: sandbox.stub().resolves([storedMedia()]),
      findByIdForUser: sandbox.stub().resolves(storedMedia()),
      findByIdsForUser: sandbox.stub().resolves([storedMedia()]),
    } as unknown as sinon.SinonStubbedInstance<MediaRepository>;
    deliveryService = {
      createDeliveryUrl: sandbox.stub().resolves({
        url: "https://delivery.example/media-1",
        expiresAt: new Date("2026-08-09T13:00:00.000Z"),
      }),
    } as sinon.SinonStubbedInstance<MediaDeliveryService>;
    logger = {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
      debug: sandbox.stub(),
    } as sinon.SinonStubbedInstance<LoggerService>;
    remoteMediaFetcher = {
      fetch: sandbox.stub().resolves({ buffer: Buffer.from("remote"), mimeType: "image/png" }),
    } as sinon.SinonStubbedInstance<RemoteMediaFetcher>;
    mediaFormatPolicy = {
      validate: sandbox.stub().callsFake(async (expectedType, declaredMimeType) => ({
        mimeType: declaredMimeType,
        extension: expectedType === "image" ? "png" : expectedType,
      })),
    } as sinon.SinonStubbedInstance<MediaFormatPolicy>;
    mediaUploadService = {
      store: sandbox.stub().callsFake(async input => storedMedia({
        userId: input.userId,
        type: input.type,
        mimeType: input.mimeType,
        contentHash: input.contentHash,
        fileSize: input.buffer.length,
        origin: input.origin,
        listedAt: input.listedAt,
        referenceState: input.referenceState,
      })),
    } as sinon.SinonStubbedInstance<MediaUploadService>;
    service = new DefaultContentMediaService(
      objectStorage,
      mediaRepository,
      deliveryService,
      config,
      logger,
      remoteMediaFetcher,
      mediaFormatPolicy,
      mediaUploadService,
    );
  });

  afterEach(() => sandbox.restore());

  it('checks ownership and size before resolving large MP4s for a different model', async () => {
    const video = storedMedia({ type: 'video', mimeType: 'video/mp4', fileSize: 2048 });
    const content = [{ type: 'video' as const, mediaId: video.id }];
    mediaRepository.findByIdForUser.resolves(video);
    mediaRepository.findByIdsForUser.resolves([video]);

    await expect(service.storeContentMedia(content, context)).to.be.rejected.and.eventually.have.property('code', 'media_video_too_large');
    expect(await service.storeContentMedia(content, { ...context, maxVideoUploadBytes: 2048 })).to.deep.equal(content);
    const earlier = await service.resolveContentMedia(content, 'model_input', context.userId, 'history');
    expect(JSON.stringify(earlier)).to.include('file size limit').and.not.include(video.id);
    const deferred = await service.resolveContentMedia(content, 'model_input', context.userId, 'defer');
    expect(deferred[0]).to.include(content[0]);
    expect(deferred[0]).not.to.have.property('url');

    mediaRepository.findByIdsForUser.resolves([]);
    await expect(service.resolveContentMedia(content, 'model_input', context.userId, 'defer'))
      .to.be.rejectedWith(ContentMediaStorageError);
    sinon.assert.notCalled(objectStorage.getObject);
  });

  it("stores generated videos above the input limit and enforces the configured output limit", async () => {
    config.getOptionalNumber.withArgs("objectStorage.maxGeneratedVideoBytes").returns(2048);
    const generated = { ...context, origin: "generated" as const };
    const video = { type: "video" as const, data: Buffer.alloc(2048), mimeType: "video/mp4" };
    await expect(service.storeBinaryMedia(video, generated)).to.eventually.include({ type: "video" });
    await expect(service.storeBinaryMedia({ ...video, data: Buffer.alloc(2049) }, generated)).to.be.rejectedWith(ContentMediaStorageError);
  });

  it("uses the generated video limit only for binary video output", async () => {
    const bytes = Buffer.alloc(1025);
    const limits = { ...context, maximumGeneratedVideoBytes: 2048 };
    const video = { type: "video" as const, data: bytes, mimeType: "video/mp4" };
    await expect(service.storeBinaryMedia(video, limits)).to.be.rejectedWith(ContentMediaStorageError);
    await expect(service.storeBinaryMedia({
      type: "image", data: bytes, mimeType: "image/png",
    }, { ...limits, origin: "generated" })).to.be.rejectedWith(ContentMediaStorageError);
    await expect(service.storeBinaryMedia({
      ...video, data: Buffer.alloc(2049),
    }, { ...limits, origin: "generated" })).to.be.rejectedWith(ContentMediaStorageError);

    await expect(service.storeBinaryMedia(video, { ...limits, origin: "generated" })).to.eventually.include({ type: "video" });
    sinon.assert.calledOnce(mediaUploadService.store);
  });

  describe('painted user image delivery', () => {
    const source = storedMedia();
    const mask = storedMedia({ id: 'mask', listedAt: null, origin: 'tool_output',
      metadata: { kind: 'image_edit_mask', sourceMediaId: source.id, sourceContentHash: source.contentHash } });
    const image = { type: 'image' as const, mediaId: source.id, editMaskMediaId: mask.id };

    it('resolves the source and its private selection once for delivery and only the source for model input', async () => {
      mediaRepository.findByIdsForUser.resolves([source, mask]);
      deliveryService.createDeliveryUrl.withArgs(mask).resolves({ url: 'https://delivery.example/mask', expiresAt: new Date(0) });
      const content = await service.resolveContentMedia([image], 'delivery', source.userId);
      const dto = MessageMapper.toDto({ role: 'user', content });
      expect(dto.content).to.have.length(1);
      expect(dto.content[0]).to.deep.include({ type: 'image', mediaId: source.id,
        editSelection: { maskMediaId: mask.id, maskUrl: 'https://delivery.example/mask', maskUrlExpiresAt: new Date(0).toISOString() } });
      expect(MessageMapper.toDto({ role: 'assistant', content }).content[0]).not.to.have.property('editSelection');
      sinon.assert.calledWithExactly(mediaRepository.findByIdsForUser, [source.id, mask.id], source.userId);

      const modelInput = await service.resolveContentMedia([image], 'model_input', source.userId);
      sinon.assert.calledWithExactly(mediaRepository.findByIdsForUser, [source.id], source.userId);
      expect(modelInput).to.have.length(1);
      expect(modelInput[0]).not.to.have.any.keys('editSelection', 'editMaskMediaId');
      sinon.assert.calledOnce(objectStorage.getObject);
    });

    it('preserves the source without disclosing an unavailable, unrelated or unowned mask', async () => {
      for (const rows of [[source], [source, { ...mask, userId: 'other' }],
        [source, { ...mask, metadata: { ...mask.metadata, sourceContentHash: 'stale' } }]]) {
        mediaRepository.findByIdsForUser.resolves(rows);
        const [resolved] = await service.resolveContentMedia([image], 'delivery', source.userId);
        expect(resolved).to.have.property('mediaId', source.id);
        expect(resolved).not.to.have.property('editSelection');
      }
      mediaRepository.findByIds.resolves([source, mask]);
      expect((await service.resolveContentMedia([image], 'delivery'))[0]).not.to.have.property('editSelection');
      mediaRepository.findByIdsForUser.resolves([source, mask]);
      deliveryService.createDeliveryUrl.withArgs(mask).rejects(new Error('temporary'));
      const [resolved] = await service.resolveContentMedia([image], 'delivery', source.userId);
      expect(resolved).to.have.property('mediaId', source.id);
      expect(resolved).not.to.have.property('editSelection');
    });

    it('discards selection annotations supplied through ordinary incoming message content', async () => {
      expect(await service.storeContentMedia([image], context)).to.deep.equal([{ type: 'image', mediaId: source.id }]);
    });

    it('rejects an internal mask supplied as an ordinary attachment and omits legacy standalone masks from model input', async () => {
      const standalone = { type: 'image' as const, mediaId: mask.id };
      mediaRepository.findByIdForUser.withArgs(mask.id, source.userId).resolves(mask);
      await expect(service.storeContentMedia([standalone], context)).to.be.rejectedWith('Attach the original image');
      mediaRepository.findByIdsForUser.resolves([source, mask]);
      const inputs = await service.resolveContentMedia([image, standalone], 'model_input', source.userId);
      expect(inputs.map(item => 'mediaId' in item ? item.mediaId : null)).to.deep.equal([source.id]);
      sinon.assert.calledOnce(objectStorage.getObject);
    });
  });

  it("stores required media as an owned canonical media ID", async () => {
    const result = await service.storeContentMedia([
      { type: "image", url: "data:image/png;base64,aGVsbG8=" },
    ], context);

    expect(result).to.deep.equal([{ type: "image", mediaId: "media-1", contentItemId: undefined }]);

    const upload = mediaUploadService.store.firstCall.args[0];

    expect(upload.path).to.equal("users/user-1/conversations/conversation-1/runs/run-1/trigger");
    expect(upload.fileName).to.match(/^0-[a-f0-9]{64}$/);
    sinon.assert.calledOnce(mediaUploadService.store);
  });

  it("stores trusted binary media with its explicit MIME type", async () => {
    const wav = Buffer.from("RIFF-wave-data");

    const result = await service.storeBinaryMedia({
      type: "audio",
      data: wav,
      mimeType: "audio/wav",
    }, {
      ...context,
      messageId: "message-1",
      origin: "realtime_audio",
      listed: false,
      scope: "realtime/response-1/audio",
    });

    expect(result).to.deep.equal({ type: "audio", mediaId: "media-1" });
    sinon.assert.calledWithExactly(mediaFormatPolicy.validate, "audio", "audio/wav", wav);
    sinon.assert.calledWithMatch(mediaUploadService.store, {
      type: "audio",
      mimeType: "audio/wav",
      origin: "realtime_audio",
      listedAt: null,
      referenceState: "pending_reference",
    });
  });

  it("maps rejected media formats to the typed invalid-media response before storage", async () => {
    mediaFormatPolicy.validate.rejects(new InvalidMediaFormatError());

    const failure = await service.storeContentMedia([
      {
        type: "document",
        url: `data:text/html;base64,${Buffer.from("<html>active</html>").toString("base64")}`,
      }
    ], context).then(() => null, error => error as { code?: string; statusCode?: number });

    expect(failure).to.include({ code: "invalid_media" });
    sinon.assert.notCalled(mediaUploadService.store);
  });

  it("accepts multi-megabyte base64 without exhausting the regexp stack", async () => {
    const buffer = Buffer.alloc(8 * 1024 * 1024, 255);
    config.getOptionalNumber.withArgs("objectStorage.maxInputMediaBytes").returns(buffer.length);

    await service.storeContentMedia([{ type: "image", url: `data:image/png;base64,${buffer.toString("base64")}` }], context);

    expect(mediaUploadService.store.firstCall.args[0].buffer?.equals(buffer)).to.equal(true);
  });

  for (const base64 of [
    "",
    "A",
    "AAA",
    "A===",
    "====",
    "AA=A",
    "AAAAAAA\n",
    "AAA\r",
    "AA A",
    "AAA-"
  ]) {
    it(`rejects malformed base64 ${JSON.stringify(base64)} before storing media`, async () => {
      let failed = false;

      try {
        await service.storeContentMedia([{ type: "image", url: `data:image/png;base64,${base64}` }], context);
      }
      catch {
        failed = true;
      }

      expect(failed).to.equal(true);
      sinon.assert.notCalled(mediaUploadService.store);
    });
  }

  it("keeps unattached recording uploads eligible for orphan cleanup without changing independent uploads", async () => {
    const input = { type: 'audio' as const, data: Buffer.from('RIFF-wave-data'), mimeType: 'audio/wav' };
    const recording = {
      userId: 'user-1',
      conversationId: 'conversation-1',
      scope: 'voice/session/segment',
      origin: 'realtime_audio' as const,
      listed: false,
      requiresReference: true
    };

    await service.storeBinaryMedia(input, recording);

    expect(mediaUploadService.store.firstCall.args[0].referenceState).to.equal('pending_reference');

    await service.storeBinaryMedia(input, { ...recording, requiresReference: false });

    expect(mediaUploadService.store.secondCall.args[0].referenceState).to.equal('independent');
  });

  it("preserves caller cancellation instead of remapping it as a storage failure", async () => {
    const abortController = new AbortController();
    const cancellation = new Error("request cancelled");
    mediaUploadService.store.callsFake(async () => {
      abortController.abort(cancellation);

      throw cancellation;
    });

    await expect(service.storeContentMedia([
      {
        type: "image",
        url: "data:image/png;base64,aGVsbG8=",
      }
    ], {
      ...context,
      abortSignal: abortController.signal,
    })).to.be.rejectedWith("request cancelled");
  });

  it("passes cancellation to the remote download before validating or registering the image", async () => {
    const controller = new AbortController();
    remoteMediaFetcher.fetch.callsFake(async (_url, options) => {
      expect(options.abortSignal).to.equal(controller.signal);
      controller.abort(new Error('generation cancelled'));
      // Fetch can finish in the same turn as cancellation.
      return { buffer: Buffer.from('received'), mimeType: 'image/png' };
    });
    await expect(service.storeContentMedia([{ type: 'image', url: 'https://provider.example/result.png' }], {
      ...context, abortSignal: controller.signal,
    })).to.be.rejectedWith('generation cancelled');
    sinon.assert.notCalled(mediaFormatPolicy.validate);
    sinon.assert.notCalled(mediaUploadService.store);
  });

  it("accepts an existing media ID only when it is owned and type-compatible", async () => {
    const result = await service.storeContentMedia([{ type: "image", mediaId: "media-1" }], context);

    expect(result).to.deep.equal([{ type: "image", mediaId: "media-1" }]);
    sinon.assert.calledOnceWithExactly(mediaRepository.findByIdForUser, "media-1", "user-1");
    sinon.assert.notCalled(mediaUploadService.store);
  });

  it("stores recognized structured input media as a media ID", async () => {
    const result = await service.storeStructuredMedia({
      type: "input_image",
      image_url: "data:image/png;base64,aGVsbG8=",
    }, context);

    expect(result).to.deep.equal({ type: "input_image", mediaId: "media-1" });
  });

  it('leaves timestamped tool arguments alone when they are not media read results', async () => {
    const argumentsList = [
      { mediaId: 'clip', start_seconds: 1, end_seconds: 2 },
      { mediaId: 'clip', timestamp_seconds: 3 },
    ];

    const stored = await service.storeStructuredMedia(argumentsList, context);

    expect(stored).to.deep.equal(argumentsList);
    expect(await service.resolveStructuredMedia(stored, 'model_input', context.userId)).to.deep.equal(argumentsList);
    sinon.assert.notCalled(mediaRepository.findByIdForUser);
    sinon.assert.notCalled(objectStorage.getObject);
  });

  it("stores and reauthorizes native audio and timestamped video reads across approval pauses", async () => {
    const audio = storedMedia({ id: "sound", type: "audio", mimeType: "audio/wav", key: "stored/sound.wav" });
    const frame = storedMedia({ id: "frame", type: "image", mimeType: "image/jpeg" });
    mediaUploadService.store.withArgs(sinon.match({ type: "audio" })).resolves(audio);
    mediaUploadService.store.withArgs(sinon.match({ type: "image" })).resolves(frame);
    mediaRepository.findByIdForUser.withArgs(audio.id, context.userId).resolves(audio);
    mediaRepository.findByIdForUser.withArgs(frame.id, context.userId).resolves(frame);
    objectStorage.getObject.withArgs(sinon.match({ key: audio.key })).resolves(Buffer.from("sound"));

    const audioUrl = "data:audio/wav;base64,c291bmQ=";
    const original = [
      { type: "input_audio", audio_url: audioUrl },
      {
        type: "video_read_call_output",
        output: {
          frames: [{ timestamp_seconds: 0, image_url: "data:image/jpeg;base64,aW1hZ2U=" }],
          audio: { start_seconds: 0.5, audio_url: audioUrl },
        },
      },
    ];

    expect(() => service.assertDurableStructuredMedia(original)).to.throw(ContentMediaStorageError);
    const stored = await service.storeStructuredMedia(original, context);
    expect(stored).to.deep.equal([
      { type: "input_audio", mediaId: "sound" },
      {
        type: "video_read_call_output",
        output: {
          frames: [{ type: "video_read_frame", timestamp_seconds: 0, mediaId: "frame" }],
          audio: { type: "video_read_audio", start_seconds: 0.5, mediaId: "sound" },
        },
      },
    ]);
    expect(await service.resolveStructuredMedia(stored, "model_input", context.userId)).to.deep.equal(original);

    const reference = { type: "input_audio", mediaId: "sound" };
    mediaRepository.findByIdForUser.withArgs(audio.id, context.userId).resolves(null);
    await expect(service.storeStructuredMedia(reference, context)).to.be.rejectedWith(ContentMediaStorageError);
    await expect(service.resolveStructuredMedia(stored, "model_input", context.userId)).to.be.rejectedWith(ContentMediaStorageError);
    await expect(service.resolveStructuredMedia(reference, "model_input")).to.be.rejectedWith(ContentMediaStorageError);
    sinon.assert.notCalled(mediaRepository.findById);
  });

  it('accepts a stored input_image only through the existing owner, ready, and image-type check', async () => {
    const reference = { type: 'input_image', mediaId: 'media-1' };
    expect(await service.storeStructuredMedia(reference, context)).to.deep.equal(reference);
    sinon.assert.calledOnceWithExactly(mediaRepository.findByIdForUser, 'media-1', context.userId);
    sinon.assert.notCalled(mediaUploadService.store);
    for (const invalid of [storedMedia({ status: 'upload_pending' }), storedMedia({ type: 'audio' })]) {
      mediaRepository.findByIdForUser.resolves(invalid);
      await expect(service.storeStructuredMedia(reference, context)).to.be.rejectedWith(ContentMediaStorageError);
      await expect(service.resolveStructuredMedia(reference, 'model_input', context.userId)).to.be.rejectedWith(ContentMediaStorageError);
    }
    sinon.assert.notCalled(objectStorage.getObject);
  });

  it('keeps a generated music receipt compact on history replay, with playable media only for delivery', async () => {
    const receipt = { audio: [{ type: 'audio', mediaId: 'media-1' }] };
    mediaRepository.findByIdForUser.resolves(storedMedia({
      type: 'audio', mimeType: 'audio/wav', origin: 'generated', fileSize: 48 * 1024 ** 2,
      metadata: { music: true, musicContinuation: 'private' },
    }));
    expect(await service.resolveStructuredMedia(receipt, 'model_input', context.userId)).to.deep.equal(receipt);
    const delivered = await service.resolveStructuredMedia(receipt, 'delivery', context.userId);
    expect(JSON.stringify(delivered)).to.contain('https://delivery.example/media-1').and.not.contain('private');
    sinon.assert.notCalled(objectStorage.getObject);
    sinon.assert.calledTwice(mediaRepository.findByIdForUser);
  });

  it('omits unavailable owner-scoped references before reading bytes or issuing delivery URLs', async () => {
    mediaRepository.findByIdsForUser.resolves([]);
    mediaRepository.findByIdForUser.resolves(null);
    const reference = { type: 'image' as const, mediaId: 'media-1' };

    expect(await service.resolveContentMedia([reference], 'delivery', context.userId)).to.deep.equal([]);
    expect(await service.resolveStructuredMedia([reference], 'model_input', context.userId)).to.deep.equal([]);
    sinon.assert.notCalled(mediaRepository.findById);
    sinon.assert.notCalled(mediaRepository.findByIds);
    sinon.assert.notCalled(deliveryService.createDeliveryUrl);
    sinon.assert.notCalled(objectStorage.getObject);
  });

  it('revalidates legacy stored input_image ownership on model and delivery reads without rewriting its receipt', async () => {
    const reference = Object.freeze({ type: 'input_image', mediaId: 'media-1' });
    const before = JSON.stringify(reference);
    expect(await service.resolveStructuredMedia(reference, 'model_input', context.userId))
      .to.deep.equal({ type: 'input_image', image_url: 'data:image/png;base64,aW1hZ2U=' });
    expect(await service.resolveStructuredMedia(reference, 'delivery', context.userId))
      .to.deep.equal({ type: 'input_image', image_url: 'https://delivery.example/media-1' });
    expect(JSON.stringify(reference)).to.equal(before);
    sinon.assert.calledTwice(mediaRepository.findByIdForUser);
    sinon.assert.alwaysCalledWithExactly(mediaRepository.findByIdForUser, 'media-1', context.userId);
    sinon.assert.notCalled(mediaRepository.findById);
  });

  it('never expands a foreign or ownerless legacy input_image into bytes or a signed URL', async () => {
    const reference = { type: 'input_image', mediaId: 'foreign-image' };
    // The unscoped lookup would find the foreign image; the authenticated owner query does not.
    mediaRepository.findById.resolves(storedMedia({ id: 'foreign-image', userId: 'another-user' }));
    mediaRepository.findByIdForUser.resolves(null);
    await expect(service.storeStructuredMedia(reference, context)).to.be.rejectedWith(ContentMediaStorageError);
    for (const purpose of ['model_input', 'delivery'] as const) {
      await expect(service.resolveStructuredMedia(reference, purpose, context.userId)).to.be.rejectedWith(ContentMediaStorageError);
      await expect(service.resolveStructuredMedia(reference, purpose)).to.be.rejectedWith(ContentMediaStorageError);
    }
    sinon.assert.notCalled(mediaRepository.findById);
    sinon.assert.notCalled(objectStorage.getObject);
    sinon.assert.notCalled(deliveryService.createDeliveryUrl);
    sinon.assert.notCalled(mediaUploadService.store);
  });

  it('keeps the existing input-byte limit after an owned input_image reference resolves', async () => {
    objectStorage.getObject.resolves(Buffer.alloc(1025));
    await expect(service.resolveStructuredMedia({ type: 'input_image', mediaId: 'media-1' }, 'model_input', context.userId))
      .to.be.rejectedWith(ContentMediaStorageError);
  });

  it("preserves native image detail across stored working-context recovery", async () => {
    const stored = await service.storeStructuredMedia({ type: 'input_image', detail: 'low',
      image_url: 'data:image/png;base64,aGVsbG8=' }, context);
    expect(stored).to.deep.equal({ type: 'input_image', detail: 'low', mediaId: 'media-1' });
    const restored = await service.resolveStructuredMedia(stored, 'model_input', context.userId);
    expect(restored).to.have.property('detail', 'low');
    expect(restored).to.have.property('image_url');
    expect(restored).not.to.have.property('mediaId');
  });

  it("resolves delivery URLs without mutating canonical media", async () => {
    const result = await service.resolveContentMedia([{ type: "image", mediaId: "media-1" }], "delivery");

    expect(result).to.deep.equal([
      {
        type: "image",
        mediaId: "media-1",
        url: "https://delivery.example/media-1",
        urlExpiresAt: "2026-08-09T13:00:00.000Z",
        fileName: "image.png",
        mimeType: "image/png",
        fileSize: 5,
        contentItemId: undefined,
      }
    ]);
  });

  it("resolves bounded data URLs only for model input", async () => {
    const result = await service.resolveContentMedia([{ type: "image", mediaId: "media-1" }], "model_input");

    expect(result).to.deep.equal([
      {
        type: "image",
        mediaId: "media-1",
        url: "data:image/png;base64,aW1hZ2U=",
        contentItemId: undefined,
      }
    ]);
  });

  it("keeps still image tool output inline for model input", async () => {
    const result = await service.resolveStructuredMedia({
      images: [{ type: 'image', mediaId: 'media-1' }],
    }, 'model_input');

    expect(result).to.deep.equal({
      images: [{
        type: 'image',
        mediaId: 'media-1',
        url: 'data:image/png;base64,aW1hZ2U=',
      }],
    });
  });

  it("describes a saved GIF to the model without sending its pixels", async () => {
    const gif = storedMedia({ mimeType: 'image/gif', fileName: 'animation.gif' });

    mediaRepository.findByIds.resolves([gif]);
    mediaRepository.findById.resolves(gif);

    const modelContent = await service.resolveContentMedia([{ type: 'image', mediaId: gif.id }], 'model_input');
    const modelResult = await service.resolveStructuredMedia({
      images: [{ type: 'image', mediaId: gif.id }],
    }, 'model_input');
    const delivered = await service.resolveStructuredMedia({
      images: [{ type: 'image', mediaId: gif.id }],
    }, 'delivery');

    expect(modelContent).to.deep.equal([]);
    expect(modelResult).to.deep.equal({
      images: [{
        type: 'image',
        mediaId: gif.id,
        fileName: 'animation.gif',
        mimeType: 'image/gif',
        fileSize: 5,
        displayedToUser: true,
        note: 'Animated GIF saved and shown in the chat. Pixel data is withheld because animated GIF is not a model image input.',
      }],
    });
    expect(JSON.stringify(modelResult)).not.to.include('data:');
    expect(JSON.stringify(modelResult)).not.to.include(gif.key);
    expect(delivered).to.deep.equal({
      images: [{
        type: 'image',
        mediaId: gif.id,
        url: 'https://delivery.example/media-1',
        urlExpiresAt: '2026-08-09T13:00:00.000Z',
        fileName: 'animation.gif',
        mimeType: 'image/gif',
        fileSize: 5,
      }],
    });
    sinon.assert.notCalled(objectStorage.getObject);
  });

  it("fails closed when required media storage is disabled", async () => {
    config.getBoolean.withArgs("objectStorage.enabled").returns(false);

    await expect(service.storeContentMedia([
      { type: "image", url: "data:image/png;base64,aGVsbG8=" },
    ], context)).to.be.rejectedWith(ContentMediaStorageError);
  });

  it("omits unavailable optional display media with sanitized metadata", async () => {
    config.getBoolean.withArgs("objectStorage.enabled").returns(false);

    const result = await service.storeDisplayMedia({
      value: { type: "image", url: "data:image/png;base64,aGVsbG8=" },
    }, context);

    expect(result).to.deep.equal({ value: { unavailable: { reason: "storage_unavailable" } } });
    sinon.assert.calledOnce(logger.warn);
  });

  it("omits invalid optional display media without failing the active tool correction loop", async () => {
    mediaFormatPolicy.validate.rejects(new InvalidMediaFormatError());

    const result = await service.storeDisplayMedia({
      value: {
        type: "document",
        url: `data:text/html;base64,${Buffer.from("<html>active</html>").toString("base64")}`,
      },
    }, context);

    expect(result).to.deep.equal({ value: { unavailable: { reason: "invalid_media" } } });
    sinon.assert.calledOnce(logger.warn);
  });

  it("rejects inline media at the canonical persistence boundary", () => {
    expect(() => service.assertDurableStructuredMedia({
      nested: { type: "image", url: "data:image/png;base64,aGVsbG8=" },
    })).to.throw(ContentMediaStorageError);
  });

  it("does not transform unrelated mediaId-shaped application data", async () => {
    const value = { report: { mediaId: "not-typed-media", label: "ordinary metadata" } };

    expect(await service.storeStructuredMedia(value, context)).to.deep.equal(value);
  });
});
