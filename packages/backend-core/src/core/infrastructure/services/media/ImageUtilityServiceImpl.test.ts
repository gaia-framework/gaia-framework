import { rejects } from "node:assert/strict";
import { expect } from "chai";
import sinon from "sinon";
import { ImageUtilityServiceImpl } from "./ImageUtilityServiceImpl.js";
import { Jimp, JimpMime } from "jimp";
import type { RemoteMediaFetcher } from "../../../domain/ports/services/media/RemoteMediaFetcher.js";
import type { ConfigService } from "@gaia-framework/config";

describe("ImageUtilityServiceImpl", () => {
  let service: ImageUtilityServiceImpl;
  let fetchStub: sinon.SinonStub;
  beforeEach(() => {
    fetchStub = sinon.stub();
    service = new ImageUtilityServiceImpl(
      { fetch: fetchStub } as unknown as RemoteMediaFetcher,
      { getNumber: (key: string) => key.endsWith("maxInputMediaBytes") ? 1024 : 100 } as unknown as ConfigService,
    );
  });

  afterEach(() => {
    sinon.restore();
  });

  describe("getImageBase64FromUrl", () => {
    it("should fetch and convert a single image URL to base64", async () => {
      const fakeBuffer = Buffer.from("fake image data");
      const fakeBase64 = "data:image/jpeg;base64,ZmFrZWltYWdlYmFzZTY0";
      const fakeImage = {
        getBase64: sinon.stub().resolves(fakeBase64)
      };

      fetchStub.resolves({ buffer: fakeBuffer, mimeType: "image/jpeg" });

      const jimpReadStub = sinon.stub(Jimp, "read").resolves(fakeImage as any);

      const result = await service.getImageBase64FromUrl("http://example.com/image.jpg");
      expect(result).to.equal("ZmFrZWltYWdlYmFzZTY0");
      expect(fetchStub.calledOnce).to.equal(true);
      expect(jimpReadStub.calledOnce).to.equal(true);
      expect(Buffer.isBuffer(jimpReadStub.firstCall.args[0])).to.equal(true);
      expect((fakeImage.getBase64 as sinon.SinonStub).calledOnceWith(JimpMime.jpeg, { quality: 80 })).to.equal(true);
    });

    it("propagates a sanitized remote-fetch failure", async () => {
      fetchStub.rejects(new Error("Remote media could not be fetched"));
      await rejects(service.getImageBase64FromUrl("http://example.com/bad.jpg"), /Remote media could not be fetched/);
    });

    it("converts inline and fetched PNGs to raw JPEG base64", async () => {
      const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFUlEQVQImWP438DwnwGKGv7///8fAEZWCPmkAn2oAAAAAElFTkSuQmCC";
      const inline = await service.getImageBase64FromUrl(`data:image/png;base64,${pngBase64}`);
      sinon.assert.notCalled(fetchStub);

      const jpeg = Buffer.from(inline, "base64");
      expect(jpeg.toString("base64")).to.equal(inline);
      const decoded = await Jimp.read(jpeg);
      expect(decoded.mime).to.equal(JimpMime.jpeg);
      expect([decoded.width, decoded.height]).to.deep.equal([2, 2]);

      fetchStub.resolves({ buffer: Buffer.from(pngBase64, "base64"), mimeType: "image/png" });
      const fetched = await service.getImageBase64FromUrl("https://example.com/image.png");
      sinon.assert.calledOnce(fetchStub);
      expect(fetched).to.equal(inline);
    });
  });

  describe("getImageBase64FromUrls", () => {
    it("should fetch and convert multiple image URLs to base64", async () => {
      const fakeBuffer = Buffer.from("fake image data");
      const fakeBase64 = "data:image/jpeg;base64,ZmFrZTE=";
      const fakeImage = {
        getBase64: sinon.stub().resolves(fakeBase64)
      };

      fetchStub.resolves({ buffer: fakeBuffer, mimeType: "image/jpeg" });

      const jimpReadStub = sinon.stub(Jimp, "read").resolves(fakeImage as any);

      const urls = [
        "http://example.com/image1.jpg",
        "http://example.com/image2.jpg"
      ];

      const results = await service.getImageBase64FromUrls(urls);
      expect(results).to.deep.equal(["ZmFrZTE=", "ZmFrZTE="]);
      expect(fetchStub.callCount).to.equal(2);
      expect(jimpReadStub.callCount).to.equal(2);
    });
  });
});
