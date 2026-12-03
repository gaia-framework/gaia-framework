import { Readable } from "node:stream";
import express from "express";
import { expect } from "chai";
import request from "supertest";
import sinon from "sinon";
import {
  BlobContentNotFoundError,
  BlobRangeNotSatisfiableError,
  InvalidBlobDeliveryTokenError,
  type SignedBlobContentService,
} from "../../../../../../domain/ports/services/storage/SignedBlobContentService.js";
import { MediaContentController } from "../../../controllers/media/MediaContentController.js";
import { MediaContentRouter } from "./MediaContentRouter.js";

describe("MediaContentRouter", () => {
  let service: SignedBlobContentService;
  let openSignedContent: sinon.SinonStub;

  beforeEach(() => {
    openSignedContent = sinon.stub();
    service = { openSignedContent, createSignedContentUrl: sinon.stub() };
  });

  it("streams full and ranged content without authentication", async () => {
    openSignedContent.onFirstCall().resolves(result("content"));
    openSignedContent.onSecondCall().resolves(result("content"));
    openSignedContent.onThirdCall().resolves({
      ...result("nt"),
      contentLength: 2,
      range: { start: 2, end: 3 },
    });
    const app = createApp(service);

    const full = await request(app).get("/api/v1/media/content/valid").expect(200);

    expect(full.text).to.equal("content");
    expect(full.headers["accept-ranges"]).to.equal("bytes");
    expect(full.headers["cross-origin-resource-policy"]).to.equal("cross-origin");
    expect(full.headers["cache-control"]).to.equal("private, max-age=0, must-revalidate");
    expect(full.headers["content-disposition"]).to.equal('attachment; filename="gaia-document.txt"');
    expect(full.headers.etag).to.equal('W/"7-1"');

    const download = await request(app).get("/api/v1/media/content/valid?download=1").expect(200);

    expect(download.headers["content-disposition"]).to.equal('attachment; filename="gaia-download.txt"');

    const partial = await request(app)
      .get("/api/v1/media/content/valid")
      .set("Range", "bytes=2-3")
      .expect(206);

    expect(partial.text).to.equal("nt");
    expect(partial.headers["content-range"]).to.equal("bytes 2-3/7");
    expect(partial.headers["cross-origin-resource-policy"]).to.equal("cross-origin");
  });

  it("serves HEAD metadata without streaming a body", async () => {
    openSignedContent.resolves(result("content"));
    const response = await request(createApp(service))
      .head("/api/v1/media/content/valid")
      .expect(200);

    expect(response.headers["content-length"]).to.equal("7");
    expect(response.headers["cross-origin-resource-policy"]).to.equal("cross-origin");
    expect(response.text).to.be.undefined;
  });

  it("maps capability, missing-object, range, and infrastructure failures safely", async () => {
    const app = createApp(service);
    openSignedContent.onCall(0).rejects(new InvalidBlobDeliveryTokenError());
    openSignedContent.onCall(1).rejects(new BlobContentNotFoundError());
    openSignedContent.onCall(2).rejects(new BlobRangeNotSatisfiableError(10));
    openSignedContent.onCall(3).rejects(new Error("C:\\secret\\path"));

    expect((await request(app).get("/api/v1/media/content/bad")).status).to.equal(403);
    expect((await request(app).get("/api/v1/media/content/missing")).status).to.equal(404);

    const range = await request(app).get("/api/v1/media/content/range");

    expect(range.status).to.equal(416);
    expect(range.headers["content-range"]).to.equal("bytes */10");

    const unavailable = await request(app).get("/api/v1/media/content/error");

    expect(unavailable.status).to.equal(503);
    expect(unavailable.text).not.to.include("secret");
  });
});

function createApp(service: SignedBlobContentService) {
  const app = express();
  const controller = new MediaContentController(service);
  const router = new MediaContentRouter(controller);
  app.use("/api/v1/media/content", router.router);

  return app;
}

function result(body: string) {
  return {
    stream: Readable.from(body),
    contentType: "text/plain; charset=utf-8",
    contentDisposition: 'attachment; filename="gaia-document.txt"',
    downloadContentDisposition: 'attachment; filename="gaia-download.txt"',
    contentLength: body.length,
    totalLength: 7,
    etag: 'W/"7-1"',
    lastModified: new Date(0),
  };
}
