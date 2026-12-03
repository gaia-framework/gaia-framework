import { expect } from "chai";
import sinon from "sinon";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { RemoteMediaFetcher } from "../../../domain/ports/services/media/RemoteMediaFetcher.js";
import type { ConfigService } from "@gaia-framework/config";
import { FileServiceImpl } from "./FileServiceImpl.js";

describe("FileServiceImpl", () => {
  afterEach(() => sinon.restore());

  it("downloads a provider input image without retaining its delivery URL", async () => {
    const logger = { error: sinon.stub() } as unknown as LoggerService;
    const fetch = sinon.stub().resolves({ buffer: Buffer.from("image"), mimeType: "image/png" });
    const service = new FileServiceImpl(
      logger,
      { fetch } as unknown as RemoteMediaFetcher,
      config() as ConfigService,
    );

    expect(await service.downloadImageAsBase64("https://delivery.example/signed"))
      .to.equal(Buffer.from("image").toString("base64"));
    sinon.assert.calledOnce(fetch);
  });

  it("accepts bounded data URL input without making a network request", async () => {
    const fetch = sinon.stub();
    const service = new FileServiceImpl(
      { error: sinon.stub() } as unknown as LoggerService,
      { fetch } as unknown as RemoteMediaFetcher,
      config() as ConfigService,
    );

    expect(await service.downloadImageAsBase64("data:image/png;base64,aW1hZ2U="))
      .to.equal("aW1hZ2U=");
    sinon.assert.notCalled(fetch);
  });

  it("logs only a sanitized category when input retrieval fails", async () => {
    const error = sinon.stub();
    const fetch = sinon.stub().rejects(new Error("https://secret.example?sig=value"));
    const service = new FileServiceImpl(
      { error } as unknown as LoggerService,
      { fetch } as unknown as RemoteMediaFetcher,
      config() as ConfigService,
    );

    await expect(service.downloadImageAsBase64("https://secret.example?sig=value"))
      .to.be.rejectedWith("Failed to download image");
    expect(JSON.stringify(error.firstCall.args)).not.to.include("secret.example");
  });
});

function config() {
  return {
    getNumber: (key: string) => key.endsWith("maxInputMediaBytes") ? 1024 : 100,
  } as unknown;
}
