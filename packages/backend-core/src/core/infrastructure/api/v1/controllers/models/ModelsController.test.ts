import { expect } from "chai";
import sinon from "sinon";
import nodeMocksHttp, { MockRequest, MockResponse } from "node-mocks-http";
import { ModelsController } from "./ModelsController.js";
import { ModelAppService } from "../../../../../application/services/models/ModelAppService.js";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { ModelType } from "../../../../../domain/types/ModelType.js";
import { LLMInfoDto } from "../../../../../application/dtos/llms/responses/LLMInfoDto.js";
import { ImageGenerationModelInfo } from "../../../../../domain/models/images/ImageGenerationModelInfo.js";
import { EmbeddingModelInfo } from "../../../../../domain/models/embeddings/EmbeddingModelInfo.js";
import { ModelAppServiceImpl } from "../../../../../application/services/models/ModelAppServiceImpl.js";
import { WinstonLoggerService } from "../../../../services/logging/WinstonLoggerService.js";
import { VideoGenerationModelInfo } from "../../../../../domain/models/videos/VideoGenerationModelInfo.js";

describe("ModelsController", () => {
  let sandbox: sinon.SinonSandbox;
  let modelAppServiceStub: sinon.SinonStubbedInstance<ModelAppService>;
  let loggerServiceStub: sinon.SinonStubbedInstance<LoggerService>;
  let controller: ModelsController;
  let req: MockRequest<any>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    modelAppServiceStub = sandbox.createStubInstance<ModelAppService>(ModelAppServiceImpl);
    modelAppServiceStub.getDefaultModel.returns("openai/gpt-5.6-terra");
    loggerServiceStub = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    controller = new ModelsController(modelAppServiceStub, loggerServiceStub);

    req = nodeMocksHttp.createRequest();
    res = nodeMocksHttp.createResponse();
    sinon.stub(res, "status").callsFake(function (code) {
      res.statusCode = code;
      return res;
    });
    sinon.stub(res, "json").callsFake(function (payload) {
      res._getJSON = payload;
      return res;
    });
    sinon.stub(res, "send").callsFake(function (payload) {
      res._getJSON = payload;
      return res;
    });
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("getModels", () => {
    for (const [accept, expanded] of [
      [undefined, false], ['*/*', false], ['application/json', false],
      ['application/vnd.gaia.model-catalog+json, application/json;q=0.9', true],
      ['application/vnd.gaia.model-catalog+json;q=0, */*', false],
    ] as const) {
      it(`serves the negotiated input modalities for ${accept ?? 'no Accept header'}`, async () => {
        const inputModalities = ['audio', 'video', 'text', 'future-input', 'image'];
        const model: LLMInfoDto = { id: 'model', providerModel: 'model', displayName: 'Model',
          provider: 'google', type: 'llm', inputModalities, inputLimits: { maxAttachments: 20, maxVideos: 10 }, supportsAgenticVideo: true, supportedHostedTools: ['hosted_search'] };
        const hosted: LLMInfoDto = {
          id: 'hosted', providerModel: 'hosted', displayName: 'Hosted', provider: 'openai', type: 'llm',
          inputModalities: ['text', 'video'],
          videoUnderstanding: {
            allowedExecutionModes: ['client', 'server'], defaultExecutionMode: 'client',
            reviewModes: ['auto'], hostedToolStrategy: 'separate_review',
          },
        };
        modelAppServiceStub.getModels.resolves([model, hosted]);
        if (accept) req.headers.accept = accept;

        await controller.getModels(req, res);

        expect(res.statusCode).to.equal(200);
        expect(res.getHeader('vary')).to.contain('Accept');
        expect(res.getHeader('content-type')).to.contain(expanded ? 'application/vnd.gaia.model-catalog+json' : 'application/json');

        const { inputLimits: _inputLimits, supportsAgenticVideo: _agenticVideo, supportedHostedTools: _hostedTools, ...legacy } = model;

        expect(res._getJSON.models[0]).to.deep.equal(expanded ? model : { ...legacy, inputModalities: ['audio', 'text', 'image'] });
        if (expanded) {
          expect(res._getJSON.models[1].videoUnderstanding.hostedToolStrategy).to.equal('separate_review');
        } else {
          expect(res._getJSON.models[1]).not.to.have.property('videoUnderstanding');
        }
        expect(model.supportsAgenticVideo).to.equal(true);
        expect(model.inputModalities).to.have.length(5);
      });
    }

    it("should return 400 for invalid type", async () => {
      req.query.type = "invalid";
      await controller.getModels(req, res);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.match(/Invalid type 'invalid'/);
    });

    it("should return models for valid type", async () => {
      req.query.type = ModelType.LLM;
      const models: LLMInfoDto[] = [
        { id: "id1", providerModel: "gpt-4", displayName: "GPT-4", provider: "openai", type: "llm" }
      ];
      modelAppServiceStub.getModels.resolves(models);

      await controller.getModels(req, res);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.models).to.deep.equal(models);
      expect(res._getJSON.defaultModel).to.equal("openai/gpt-5.6-terra");
    });

    for (const type of [ModelType.VIDEO, ModelType.SPEECH_TO_TEXT, ModelType.TEXT_TO_SPEECH]) {
      it(`should accept ${type} as a model type`, async () => {
        req.query.type = type;
        modelAppServiceStub.getModels.resolves([]);

        await controller.getModels(req, res);

        expect(res.statusCode).to.equal(200);
        expect(modelAppServiceStub.getModels.calledOnceWithExactly(type)).to.equal(true);
      });
    }

    it("should handle errors", async () => {
      req.query.type = ModelType.LLM;
      modelAppServiceStub.getModels.rejects(new Error("fail"));

      await controller.getModels(req, res);

      expect(res.statusCode).to.equal(500);
      expect(res._getJSON.error).to.match(/An error occurred while getting the models/);
      expect(loggerServiceStub.error.called).to.equal(true);
    });
  });

  describe("getImageModels", () => {
    it("should return image models", async () => {
      const models: ImageGenerationModelInfo[] = [
        { id: "img1", providerModel: "dalle", displayName: "DALL-E", provider: "openai", type: "image" }
      ];
      modelAppServiceStub.getImageModels.resolves(models);

      await controller.getImageModels(req, res);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.models).to.deep.equal(models);
    });

    it("should handle errors", async () => {
      modelAppServiceStub.getImageModels.rejects(new Error("fail"));

      await controller.getImageModels(req, res);

      expect(res.statusCode).to.equal(500);
      expect(res._getJSON.error).to.match(/An error occurred while getting the image models/);
      expect(loggerServiceStub.error.called).to.equal(true);
    });
  });

  describe("getEmbeddingModels", () => {
    it("should return embedding models", async () => {
      const models: EmbeddingModelInfo[] = [
        { id: "emb1", providerModel: "ada", displayName: "Ada", provider: "openai", type: "embedding", dimension: 1536 }
      ];
      modelAppServiceStub.getEmbeddingModels.resolves(models);

      await controller.getEmbeddingModels(req, res);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.models).to.deep.equal(models);
    });

    it("should handle errors", async () => {
      modelAppServiceStub.getEmbeddingModels.rejects(new Error("fail"));

      await controller.getEmbeddingModels(req, res);

      expect(res.statusCode).to.equal(500);
      expect(res._getJSON.error).to.match(/An error occurred while getting the embedding models/);
      expect(loggerServiceStub.error.called).to.equal(true);
    });
  });

  describe("getLLMModels", () => {
    it("should return LLM models", async () => {
      const models: LLMInfoDto[] = [
        { id: "id1", providerModel: "gpt-4", displayName: "GPT-4", provider: "openai", type: "llm" }
      ];
      modelAppServiceStub.getLLMModels.resolves(models);

      await controller.getLLMModels(req, res);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.models).to.deep.equal(models);
      expect(res._getJSON.defaultModel).to.equal("openai/gpt-5.6-terra");
    });

    it("should handle errors", async () => {
      modelAppServiceStub.getLLMModels.rejects(new Error("fail"));

      await controller.getLLMModels(req, res);

      expect(res.statusCode).to.equal(500);
      expect(res._getJSON.error).to.match(/An error occurred while getting the models/);
      expect(loggerServiceStub.error.called).to.equal(true);
    });
  });

  describe("getVideoModels", () => {
    it("should return video models", async () => {
      const models: VideoGenerationModelInfo[] = [
        { id: "vid1", providerModel: "sd-video", displayName: "Stable Video", provider: "stability", type: "video" }
      ];
      modelAppServiceStub.getVideoModels.resolves(models);

      await controller.getVideoModels(req, res);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.models).to.deep.equal(models);
    });

    it("should handle errors", async () => {
      modelAppServiceStub.getVideoModels.rejects(new Error("fail"));

      await controller.getVideoModels(req, res);

      expect(res.statusCode).to.equal(500);
      expect(res._getJSON.error).to.match(/An error occurred while getting the video models/);
      expect(loggerServiceStub.error.called).to.equal(true);
    });
  });
});
