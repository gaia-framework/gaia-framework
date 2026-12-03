import { expect } from "chai";
import sinon from "sinon";
import { EventEmitter } from 'node:events';
import nodeMocksHttp, { MockRequest, MockResponse } from "node-mocks-http";
import { MediaController } from "./MediaController.js";
import { MediaAppService } from "../../../../../application/services/media/MediaAppService.js";
import { MediaDto } from "../../../../../application/dtos/media/responses/MediaDto.js";
import { MediaAppServiceImpl } from "../../../../../application/services/media/MediaAppServiceImpl.js";
import { AppError } from "../../../../../../shared/types/errorTypes.js";

describe("MediaController", () => {
  let sandbox: sinon.SinonSandbox;
  let mediaAppServiceStub: sinon.SinonStubbedInstance<MediaAppService>;
  let controller: MediaController;
  let req: MockRequest<any>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    mediaAppServiceStub = sandbox.createStubInstance<MediaAppService>(MediaAppServiceImpl);
    controller = new MediaController(mediaAppServiceStub);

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
    sinon.stub(res, "send").callsFake(function () {
      res._isSent = true;
      return res;
    });
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('downloadImage', () => {
    it('requires authentication before reading private bytes', async () => {
      await controller.downloadImage(req, res);
      expect(res.statusCode).to.equal(401);
      sinon.assert.notCalled(mediaAppServiceStub.downloadImage);
    });

    it('sends original bytes with attachment, MIME and private no-store headers', async () => {
      req.userId = 'user-1'; req.params.id = 'image-1';
      const bytes = Buffer.from('original');
      mediaAppServiceStub.downloadImage.resolves({ bytes, mimeType: 'image/webp', fileName: 'original.webp' });
      await controller.downloadImage(req, res);
      expect(res.getHeader('Content-Type')).to.equal('image/webp');
      expect(res.getHeader('Cache-Control')).to.equal('private, no-store');
      expect(res.getHeader('Content-Disposition')).to.equal('attachment; filename="original.webp"');
      sinon.assert.calledWith(res.send as sinon.SinonStub, bytes);
      expect(mediaAppServiceStub.downloadImage.firstCall.args.slice(0, 2)).to.deep.equal(['image-1', 'user-1']);
    });

    it('cancels storage work when the response closes and does not send late bytes', async () => {
      req.userId = 'user-1'; req.params.id = 'image-1';
      mediaAppServiceStub.downloadImage.callsFake(async (_id, _owner, signal) => {
        res.emit('close');
        expect(signal?.aborted).to.equal(true);
        throw new Error('private storage failure');
      });
      await controller.downloadImage(req, res);
      sinon.assert.notCalled(res.send as sinon.SinonStub);
      sinon.assert.notCalled(res.json as sinon.SinonStub);
    });
  });

  describe("listMedia", () => {
    it("should return 401 if userId is missing", async () => {
      req.userId = undefined;
      await controller.listMedia(req as any, res as any);
      expect(res.statusCode).to.equal(401);
      expect(res._getJSON).to.deep.equal({ code: "unauthorized", message: "Unauthorized." });
    });

    it("should return media list for user", async () => {
      req.userId = "user1";
      const mediaList = { items: [mediaDto()], nextCursor: null };
      mediaAppServiceStub.listMedia.resolves(mediaList);

      await controller.listMedia(req as any, res as any);

      expect(mediaAppServiceStub.listMedia.calledOnceWith("user1")).to.equal(true);
      expect(res._getJSON).to.deep.equal(mediaList);
    });

    it("should handle errors and return 500", async () => {
      req.userId = "user1";
      mediaAppServiceStub.listMedia.rejects(new Error("fail"));
      await controller.listMedia(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getJSON).to.deep.equal({ code: "media_request_failed", message: "Media request failed." });
    });

    it("rejects unsupported media filters instead of passing unchecked values inward", async () => {
      req.userId = "user1";
      req.query = { type: "executable" };

      await controller.listMedia(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON).to.deep.equal({
        code: "invalid_media_filter",
        message: "The media type filter is invalid.",
      });
      sinon.assert.notCalled(mediaAppServiceStub.listMedia);
    });

    it("rejects unsupported media sort values", async () => {
      req.userId = "user1";
      req.query = { sort: "random" };

      await controller.listMedia(req as any, res as any);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON).to.deep.equal({
        code: "invalid_media_filter",
        message: "The media sort filter is invalid.",
      });
      sinon.assert.notCalled(mediaAppServiceStub.listMedia);
    });
  });

  describe("getMedia", () => {
    it("should return 401 if userId is missing", async () => {
      req.userId = undefined;
      req.params = { id: "id1" };
      await controller.getMedia(req as any, res as any);
      expect(res.statusCode).to.equal(401);
      expect(res._getJSON).to.deep.equal({ code: "unauthorized", message: "Unauthorized." });
    });

    it("should return media for user", async () => {
      req.userId = "user1";
      req.params = { id: "id1" };
      const media = mediaDto();
      mediaAppServiceStub.getMedia.resolves(media);

      await controller.getMedia(req as any, res as any);

      expect(mediaAppServiceStub.getMedia.calledOnceWith("id1", "user1")).to.equal(true);
      expect(res._getJSON).to.deep.equal(media);
    });

    it("should handle errors and return 500", async () => {
      req.userId = "user1";
      req.params = { id: "id1" };
      mediaAppServiceStub.getMedia.rejects(new Error("fail"));
      await controller.getMedia(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getJSON).to.deep.equal({ code: "media_request_failed", message: "Media request failed." });
    });
  });

  describe("deleteMedia", () => {
    it("should return 401 if userId is missing", async () => {
      req.userId = undefined;
      req.params = { id: "id1" };
      await controller.deleteMedia(req as any, res as any);
      expect(res.statusCode).to.equal(401);
      expect(res._getJSON).to.deep.equal({ code: "unauthorized", message: "Unauthorized." });
    });

    it("should delete media and return 204", async () => {
      req.userId = "user1";
      req.params = { id: "id1" };
      mediaAppServiceStub.deleteMedia.resolves();

      await controller.deleteMedia(req as any, res as any);

      expect(mediaAppServiceStub.deleteMedia.calledOnceWith("id1", "user1")).to.equal(true);
      expect(res.statusCode).to.equal(204);
      expect(res._isSent).to.equal(true);
    });

    it("should return 404 if not found error", async () => {
      req.userId = "user1";
      req.params = { id: "id1" };
      mediaAppServiceStub.deleteMedia.rejects(new AppError(404, "Media not found.", { code: "media_not_found" }));

      await controller.deleteMedia(req as any, res as any);

      expect(res.statusCode).to.equal(404);
      expect(res._getJSON).to.deep.equal({ code: "media_not_found", message: "Media not found." });
    });

    it("should return 403 if not authorized error", async () => {
      req.userId = "user1";
      req.params = { id: "id1" };
      mediaAppServiceStub.deleteMedia.rejects(new AppError(403, "Media access denied.", { code: "media_forbidden" }));

      await controller.deleteMedia(req as any, res as any);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON).to.deep.equal({ code: "media_forbidden", message: "Media access denied." });
    });

    it("should handle other errors and return 500", async () => {
      req.userId = "user1";
      req.params = { id: "id1" };
      mediaAppServiceStub.deleteMedia.rejects(new Error("fail"));

      await controller.deleteMedia(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getJSON).to.deep.equal({ code: "media_request_failed", message: "Media request failed." });
    });
  });
});

function mediaDto(): MediaDto {
  return {
    id: "id1",
    type: "image",
    mimeType: "image/png",
    fileName: "media.png",
    signedUrl: "https://media.url",
    signedUrlExpiresAt: "2026-08-09T13:00:00.000Z",
    fileSize: 42,
    origin: "uploaded",
    listedAt: "2026-08-09T12:00:00.000Z",
    status: "ready",
    createdAt: "2026-08-09T12:00:00.000Z",
    updatedAt: "2026-08-09T12:00:00.000Z",
  };
}
