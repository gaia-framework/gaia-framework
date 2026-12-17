import { expect } from "chai";
import sinon from "sinon";
import { ImageServiceImpl } from "./ImageServiceImpl.js";
import { ImageGenerationProviderFactory } from "../../factories/images/ImageGenerationProviderFactory.js";
import { ImageGenerationModelInfo } from "../../models/images/ImageGenerationModelInfo.js";
import { ImageGenerationProviderFactoryImpl } from "../../factories/images/ImageGenerationProviderFactoryImpl.js";
import { OpenAIImageGenerationProvider } from "../../../infrastructure/ai/images/openai/OpenAIImageGenerationProvider.js";
import { ImageGenerationProvider } from "../../ports/ai/images/ImageGenerationProvider.js";

describe("ImageServiceImpl", () => {
  let factoryMock: sinon.SinonStubbedInstance<ImageGenerationProviderFactory>;
  let providerMock: sinon.SinonStubbedInstance<ImageGenerationProvider>;
  let imageService: ImageServiceImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    factoryMock = sandbox.createStubInstance(ImageGenerationProviderFactoryImpl);
    providerMock = sandbox.createStubInstance(OpenAIImageGenerationProvider);

    factoryMock.getDefaultModel.returns("default-image-model");
    factoryMock.getService.withArgs("default-image-model").returns(providerMock);

    imageService = new ImageServiceImpl(factoryMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("generateImages", () => {
    it("should generate images as URLs using default model if none provided", async () => {
      const prompt = "A cat in space";
      const images = [
        "https://example.com/image1.png",
        "https://example.com/image2.png"
      ];
      providerMock.generateImages.resolves(images);

      const result = await imageService.generateImages(prompt);
      sinon.assert.calledOnceWithExactly(factoryMock.getService, "default-image-model");
      sinon.assert.calledOnceWithExactly(providerMock.generateImages, { prompt, model: "default-image-model", numberOfImages: undefined }, undefined);
      expect(result).to.deep.equal(images);
      expect(result[0]).to.match(/^https?:\/\//);
    });

    it("should generate images as base64 using provided model and numberOfImages", async () => {
      const prompt = "A dog in a hat";
      const model = "custom-image-model";
      const numberOfImages = 2;
      const images = [
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA...",
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA..."
      ];
      factoryMock.getService.withArgs(model).returns(providerMock);
      providerMock.generateImages.resolves(images);

      const result = await imageService.generateImages(prompt, model, numberOfImages, undefined, "owner");
      sinon.assert.calledOnceWithExactly(factoryMock.getService, model);
      sinon.assert.calledOnceWithExactly(providerMock.generateImages, { prompt, model, numberOfImages }, "owner");
      expect(result).to.deep.equal(images);
      expect(result[0]).to.match(/^data:image\/png;base64,/);
    });
  });

  describe("getModels", () => {
    it("should return models from factory", () => {
      const models: ImageGenerationModelInfo[] = [
        {
          id: "img-model-1",
          providerModel: "provider-img-model-1",
          displayName: "Image Model 1",
          provider: "providerA",
          type: "image"
        }
      ];
      factoryMock.getModels.returns(models);

      const result = imageService.getModels();
      expect(result).to.equal(models);
    });
  });

  describe("getDefaultModel", () => {
    it("should return default model from factory", () => {
      factoryMock.getDefaultModel.returns("default-image-model");
      const result = imageService.getDefaultModel();
      expect(result).to.equal("default-image-model");
    });
  });
});
