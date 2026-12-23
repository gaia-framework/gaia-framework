import { expect } from "chai";
import sinon from "sinon";
import { EventEmitter } from 'node:events';
import nodeMocksHttp, { MockRequest, MockResponse } from "node-mocks-http";
import { ImageSourceGenerationService } from '../../../../../application/services/media/ImageSourceGenerationService.js';
import { PreparedImageLayers } from '../../../../../application/services/media/PreparedImageLayers.js';
import { ImagesController } from "./ImagesController.js";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { ImageAppService } from "../../../../../application/services/media/ImageAppService.js";
import { WinstonLoggerService } from "../../../../services/logging/WinstonLoggerService.js";
import { ImageAppServiceImpl } from "../../../../../application/services/media/ImageAppServiceImpl.js";
import { ContentMediaStorageError } from "../../../../../domain/errors/ContentMediaStorageError.js";

describe("ImagesController", () => {
  let sandbox: sinon.SinonSandbox;
  let loggerServiceStub: sinon.SinonStubbedInstance<LoggerService>;
  let imageAppServiceStub: sinon.SinonStubbedInstance<ImageAppService>;
  let controller: ImagesController;
  let req: MockRequest<any>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    loggerServiceStub = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    imageAppServiceStub = sandbox.createStubInstance<ImageAppService>(ImageAppServiceImpl);

    controller = new ImagesController(loggerServiceStub, imageAppServiceStub);

    req = nodeMocksHttp.createRequest();
    res = nodeMocksHttp.createResponse({ eventEmitter: EventEmitter });
    sinon.stub(res, "status").callsFake(function (code) {
      res.statusCode = code;
      return res;
    });
    sinon.stub(res, "json").callsFake(function (payload) {
      res._getJSON = payload;
      return res;
    });
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('createLayerDocument', () => {
    it('reports a layer queue timeout without leaking details or retrying the request', async () => {
      const sources = sandbox.createStubInstance(ImageSourceGenerationService);
      const route = new ImagesController(loggerServiceStub, imageAppServiceStub, sources);
      sources.createLayerDocument.rejects(new DOMException('queue details', 'TimeoutError'));
      req.userId = 'owner';
      req.body = { sourceMediaId: 'poster', model: 'design' };

      await route.createLayerDocument(req, res);

      expect(res.statusCode).to.equal(504);
      expect(res._getJSON).to.deep.equal({ error: 'Preparing editable layers timed out.' });
      sinon.assert.calledOnce(sources.createLayerDocument);
    });

    it('separates prepared documents from provider requests and never falls back to paid extraction', async () => {
      const sources = sandbox.createStubInstance(ImageSourceGenerationService);
      const prepared = sandbox.createStubInstance(PreparedImageLayers);
      const route = new ImagesController(loggerServiceStub, imageAppServiceStub, sources, prepared);
      const document = { sourceMediaId: 'poster', layerDocumentId: 'prepared' };
      req.userId = 'owner';

      for (const extra of [{ model: 'model' }, { editableText: false }, { prompt: 'Again' }, { userId: 'other' }]) {
        req.body = { ...document, ...extra };
        await route.createLayerDocument(req, res);
        expect(res.statusCode).to.equal(400);
      }
      sinon.assert.notCalled(prepared.open);

      req.body = document;
      prepared.open.resolves('<svg/>');
      res.statusCode = 200;
      await route.createLayerDocument(req, res);
      expect(res._getJSON).to.deep.equal({ svg: '<svg/>' });
      expect(res.getHeader('Cache-Control')).to.equal('no-store');
      sinon.assert.calledOnceWithMatch(prepared.open, 'owner', 'poster', 'prepared', sinon.match.instanceOf(AbortSignal));
      sinon.assert.notCalled(sources.createLayerDocument);
    });
  });

  describe("generateImagesFromPrompt", () => {
    it("should return 400 if request data is invalid", async () => {
      req.body = { prompt: 123 }; // invalid type
      await controller.generateImagesFromPrompt(req as any, res as any);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.match(/Invalid request data:/);
    });

    it("should return 401 if userId is missing", async () => {
      req.body = { prompt: "Draw a cat", model: "modelA" };
      req.userId = undefined;
      await controller.generateImagesFromPrompt(req as any, res as any);
      expect(res.statusCode).to.equal(401);
      expect(res._getJSON.error).to.equal("Unauthorized: Missing userId");
    });

    it("should call imageAppService.generateImages and return images", async () => {
      req.body = { prompt: "Draw a cat", model: "modelA" };
      req.userId = "user123";
      const result = { urls: ["img1.png", "img2.png"], media: [] };
      imageAppServiceStub.generateImages.resolves(result);

      await controller.generateImagesFromPrompt(req as any, res as any);

      expect(imageAppServiceStub.generateImages.calledOnceWith("user123", "Draw a cat", "modelA")).to.equal(true);
      expect(res._getJSON).to.deep.equal({ images: result.urls, media: result.media });
    });

    it("forwards GPT Image 2.6 GIF controls through the authenticated HTTP boundary", async () => {
      req.body = { prompt: "Animate a cat", model: "openai/gpt-image-2.6-flare", numberOfImages: 1,
        size: "auto", quality: "low", outputFormat: "gif", frameCount: 8, frameDurationMs: 120 };
      req.userId = "user123";
      imageAppServiceStub.generateImages.resolves({ urls: [], media: [] });

      await controller.generateImagesFromPrompt(req as any, res as any);

      const call = imageAppServiceStub.generateImages.firstCall;
      expect(call.args.slice(0, 4)).to.deep.equal(["user123", "Animate a cat", "openai/gpt-image-2.6-flare", 1]);
      expect(call.args[4]).to.include({
        size: "auto", quality: "low", outputFormat: "gif", frameCount: 8, frameDurationMs: 120,
      });
      expect(call.args[4]?.abortSignal).to.be.instanceOf(AbortSignal);
    });

    it("returns a sanitized provider failure without exposing the upstream error", async () => {
      req.body = { prompt: "Draw a cat" };
      req.userId = "user123";
      imageAppServiceStub.generateImages.rejects(new Error("private upstream payload"));

      await controller.generateImagesFromPrompt(req as any, res as any);

      expect(loggerServiceStub.error.calledWithMatch("Image generation request failed")).to.equal(true);
      expect(res.statusCode).to.equal(502);
      expect(res._getJSON).to.deep.equal({
        error: "Image generation failed",
        code: "image_generation_failed",
      });
      expect(JSON.stringify(res._getJSON)).not.to.include("private upstream payload");
    });

    it("preserves the typed storage-unavailable response", async () => {
      req.body = { prompt: "Draw a cat" };
      req.userId = "user123";
      imageAppServiceStub.generateImages.rejects(new ContentMediaStorageError());

      await controller.generateImagesFromPrompt(req as any, res as any);

      expect(res.statusCode).to.equal(503);
      expect(res._getJSON).to.deep.equal({
        error: "Required content media could not be stored",
        code: "content_storage_unavailable",
      });
    });
  });
});
