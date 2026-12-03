import { expect } from "chai";
import sinon from "sinon";
import { VideoServiceImpl } from "./VideoServiceImpl.js";
import { VideoGenerationProviderFactory } from "../../factories/videos/VideoGenerationProviderFactory.js";
import { VideoGenerationProvider } from "../../ports/ai/videos/VideoGenerationProvider.js";
import { VideoGenerationModelInfo } from "../../models/videos/VideoGenerationModelInfo.js";
import { VideoGenerationProviderFactoryImpl } from "../../factories/videos/VideoGenerationProviderFactoryImpl.js";
import { GoogleVideoGenerationProvider } from "../../../infrastructure/ai/videos/google/GoogleVideoGenerationProvider.js";

describe("VideoServiceImpl", () => {
  let factoryMock: sinon.SinonStubbedInstance<VideoGenerationProviderFactory>;
  let providerMock: sinon.SinonStubbedInstance<VideoGenerationProvider>;
  let videoService: VideoServiceImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    factoryMock = sandbox.createStubInstance(VideoGenerationProviderFactoryImpl);
    providerMock = sandbox.createStubInstance(GoogleVideoGenerationProvider);

    factoryMock.getDefaultModel.returns("default-model");
    factoryMock.getService.withArgs("default-model").returns(providerMock);

    videoService = new VideoServiceImpl(factoryMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("generateVideo", () => {
    it("should generate video using default model if none provided", async () => {
      const prompt = "Generate a video";
      const videoData = new Uint8Array([1, 2, 3]);
      providerMock.generateVideo.resolves(videoData);

      const result = await videoService.generateVideo(prompt);
      sinon.assert.calledOnceWithExactly(factoryMock.getService, "default-model");
      sinon.assert.calledOnceWithExactly(providerMock.generateVideo, { prompt, model: "default-model" });
      expect(result).to.equal(videoData);
    });

    it("should generate video using provided model", async () => {
      const prompt = "Generate a video";
      const model = "custom-model";
      const videoData = new Uint8Array([4, 5, 6]);
      factoryMock.getService.withArgs(model).returns(providerMock);
      providerMock.generateVideo.resolves(videoData);

      const result = await videoService.generateVideo(prompt, model);
      sinon.assert.calledOnceWithExactly(factoryMock.getService, model);
      sinon.assert.calledOnceWithExactly(providerMock.generateVideo, { prompt, model });
      expect(result).to.equal(videoData);
    });
  });

  describe("getModels", () => {
    it("should return models from factory", () => {
      const models: VideoGenerationModelInfo[] = [
        {
          id: "model1",
          providerModel: "provider-model1",
          displayName: "Model 1",
          provider: "providerA",
          type: "video"
        }
      ];
      factoryMock.getModels.returns(models);

      const result = videoService.getModels();
      expect(result).to.equal(models);
    });
  });

  describe("getDefaultModel", () => {
    it("should return default model from factory", () => {
      factoryMock.getDefaultModel.returns("default-model");
      const result = videoService.getDefaultModel();
      expect(result).to.equal("default-model");
    });
  });
});