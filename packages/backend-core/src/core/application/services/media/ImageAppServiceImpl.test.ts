import { expect } from "chai";
import { rejects } from 'node:assert/strict';
import { withinRun, type Operation } from '../../../../shared/utils/diagnostics/RunOperations.js';
import sinon from "sinon";
import type { Media } from "../../../domain/models/media/Media.js";
import type { MediaRepository } from "../../../domain/ports/repositories/media/MediaRepository.js";
import type { ContentMediaService } from "../../../domain/ports/services/media/ContentMediaService.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { ImageService } from "../../../domain/services/media/ImageService.js";
import type { MediaDeliveryService } from "./MediaDeliveryService.js";
import { ImageAppServiceImpl } from "./ImageAppServiceImpl.js";

describe("ImageAppServiceImpl", () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function fixture() {
    const imageService = {
      generateImages: sandbox.stub().resolves(["https://provider.example/image.png"]),
      getDefaultModel: sandbox.stub().returns("image-model"),
    } as unknown as sinon.SinonStubbedInstance<ImageService>;
    const logger = { info: sandbox.stub() } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const contentMedia = {
      storeContentMedia: sandbox.stub().resolves([{ type: "image", mediaId: "media-1" }]),
    } as unknown as sinon.SinonStubbedInstance<ContentMediaService>;
    const registered: Media = {
      id: "media-1", userId: "user-1", type: "image", mimeType: "image/png", fileName: "image.png",
      bucket: "private", key: "image.png", contentHash: "hash", fileSize: 1,
      origin: "generated", status: "ready", referenceState: "independent",
      uploadLeaseToken: null, uploadLeaseExpiresAt: null, uploadAttempts: 1, lastUploadError: null,
      createdAt: new Date(), updatedAt: new Date(),
      listedAt: new Date(), prompt: "A cat", generationModel: "image-model",
    };
    const repository = {
      updateGenerationDetails: sandbox.stub().resolves(registered),
    } as unknown as sinon.SinonStubbedInstance<MediaRepository>;
    const delivery = {
      createDeliveryUrl: sandbox.stub().resolves({ url: "https://delivery.example/media-1", expiresAt: new Date() }),
    } as sinon.SinonStubbedInstance<MediaDeliveryService>;
    const service = new ImageAppServiceImpl(imageService, logger, contentMedia, repository, delivery);
    return { service, imageService, contentMedia, repository, delivery };
  }

  it('reports a failed metadata write without attempting delivery or regenerating', async () => {
    const { service, imageService, repository, delivery } = fixture();
    const operations: Operation[] = [];
    const failure = new Error('private metadata write');
    repository.updateGenerationDetails.rejects(failure);
    await rejects(withinRun(() => service.generateImages('owner', 'test'),
      batch => operations.push(...batch.operations)), error => error === failure);
    expect(operations.filter(op => op.kind === 'media').map(op => [op.name, op.status])).to.deep.equal([
      ['image_provider', 'completed'], ['image_save', 'failed'],
    ]);
    sinon.assert.calledOnce(imageService.generateImages);
    sinon.assert.notCalled(delivery.createDeliveryUrl);
  });

  it("registers generated images and returns compatible URLs plus typed media", async () => {
    const { service, imageService, contentMedia } = fixture();
    const signal = new AbortController().signal;
    const result = await service.generateImages("user-1", "A cat", undefined, undefined, { abortSignal: signal });
    sinon.assert.calledOnceWithExactly(imageService.generateImages, "A cat", undefined, undefined, { abortSignal: signal }, "user-1");

    expect(result.urls).to.deep.equal(["https://delivery.example/media-1"]);
    expect(result.media[0]).to.include({ id: "media-1", type: "image" });
    sinon.assert.calledOnceWithMatch(contentMedia.storeContentMedia, sinon.match.array, {
      userId: "user-1", origin: "generated", listed: true, abortSignal: sinon.match.same(signal),
    });
  });
});
