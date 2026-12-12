import { expect } from "chai";
import sinon from "sinon";
import { ImageGenerationProviderFactoryImpl } from "./ImageGenerationProviderFactoryImpl.js";
import { ImageGenerationProvider } from "../../ports/ai/images/ImageGenerationProvider.js";
import { LoggerService } from "../../ports/services/LoggerService.js";
import { ImageGenerationModelInfo } from "../../models/images/ImageGenerationModelInfo.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";

describe("ImageGenerationProviderFactoryImpl", () => {
  let providerMocks: ImageGenerationProvider[];
  let loggerMock: sinon.SinonStubbedInstance<LoggerService>;
  let factory: ImageGenerationProviderFactoryImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();

    // Use plain objects for providers, stub methods with sinon
    providerMocks = [
      {
        id: "openai",
        getModels: sandbox.stub(),
        generateImages: sandbox.stub()
      } as ImageGenerationProvider,
      {
        id: "bfl",
        getModels: sandbox.stub(),
        generateImages: sandbox.stub()
      } as ImageGenerationProvider,
      {
        id: "google",
        getModels: sandbox.stub(),
        generateImages: sandbox.stub()
      } as ImageGenerationProvider,
    ];

    loggerMock = sandbox.createStubInstance(WinstonLoggerService);

    factory = new ImageGenerationProviderFactoryImpl(
      providerMocks,
      loggerMock
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("should return the correct provider for bfl/ models", () => {
    const result = factory.getService("bfl/sdxl");
    expect(result).to.equal(providerMocks[1]);
  });

  it("should return the correct provider for openai/ models", () => {
    const result = factory.getService("openai/dalle");
    expect(result).to.equal(providerMocks[0]);
  });

  it("should return the correct provider for google/ models", () => {
    const result = factory.getService("google/imagegen");
    expect(result).to.equal(providerMocks[2]);
  });

  it("should log and throw for unsupported models", () => {
    expect(() => factory.getService("unknown/model")).to.throw("Unsupported image model provider: unknown/model");
    sinon.assert.calledOnce(loggerMock.info);
    sinon.assert.calledWith(loggerMock.info, sinon.match.string);
  });

  it("should return all models from all providers", () => {
    const openaiModels: ImageGenerationModelInfo[] = [
      { id: "openai1", providerModel: "dalle", displayName: "DALL-E", provider: "openai", type: "image" }
    ];
    const bflModels: ImageGenerationModelInfo[] = [
      { id: "bfl1", providerModel: "sdxl", displayName: "SDXL", provider: "bfl", type: "image" }
    ];
    const googleModels: ImageGenerationModelInfo[] = [
      { id: "google1", providerModel: "imagegen", displayName: "ImageGen", provider: "google", type: "image" }
    ];

    (providerMocks[0].getModels as sinon.SinonStub).returns(openaiModels);
    (providerMocks[1].getModels as sinon.SinonStub).returns(bflModels);
    (providerMocks[2].getModels as sinon.SinonStub).returns(googleModels);

    const result = factory.getModels();
    expect(result).to.deep.equal([...openaiModels, ...bflModels, ...googleModels]);
    (providerMocks[1].getModels as sinon.SinonStub).throws(new Error("offline"));
    expect(factory.getModels()).to.deep.equal([...openaiModels, ...googleModels]);
  });

  it("should return the default model string", () => {
    expect(factory.getDefaultModel()).to.equal("openai/gpt-image-2.5-flare");
  });
});
