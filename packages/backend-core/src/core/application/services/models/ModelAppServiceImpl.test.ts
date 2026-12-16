import { expect } from "chai";
import sinon from "sinon";
import { ModelAppServiceImpl } from "./ModelAppServiceImpl.js";
import { LLMInfoMapper } from "../../mappers/llms/LLMInfoMapper.js";
import { EmbeddingService } from "../../../domain/services/memory/EmbeddingService.js";
import { ImageService } from "../../../domain/services/media/ImageService.js";
import { MusicProviderRegistry } from "../../../domain/services/media/MusicProviderRegistry.js";
import type { MusicGenerationModelInfo } from "../../../domain/ports/ai/music/MusicGenerationProvider.js";
import { VideoService } from "../../../domain/services/media/VideoService.js";
import { LLMProvider } from "../../../domain/ports/ai/llm/LLMProvider.js";
import { LLMInfoDto } from "../../dtos/llms/index.js";
import { EmbeddingModelInfo } from "../../../domain/models/embeddings/EmbeddingModelInfo.js";
import { ImageGenerationModelInfo } from "../../../domain/models/images/ImageGenerationModelInfo.js";
import { VideoGenerationModelInfo } from "../../../domain/models/videos/VideoGenerationModelInfo.js";
import { EmbeddingServiceImpl } from "../../../domain/services/memory/EmbeddingServiceImpl.js";
import { ImageServiceImpl } from "../../../domain/services/media/ImageServiceImpl.js";
import { VideoServiceImpl } from "../../../domain/services/media/VideoServiceImpl.js";
import { OpenAILLMProvider } from "../../../infrastructure/ai/llm/providers/openai/OpenAILLMProvider.js";
import { AzureLLMProvider } from "../../../infrastructure/ai/llm/providers/azure/AzureLLMProvider.js";
import { ModelService } from "../../../domain/services/models/ModelService.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { createAIExecutionFailure } from "../../../domain/errors/AIExecutionFailure.js";
import { SpeechProviderFactory } from "../../../domain/factories/speech/SpeechProviderFactory.js";
import { SpeechToTextModelInfo, TextToSpeechModelInfo } from "../../../domain/models/speech/SpeechModelInfo.js";

describe("ModelAppServiceImpl", () => {
  let embeddingServiceMock: sinon.SinonStubbedInstance<EmbeddingService>;
  let imageServiceMock: sinon.SinonStubbedInstance<ImageService>;
  let videoServiceMock: sinon.SinonStubbedInstance<VideoService>;
  let music: MusicProviderRegistry;
  let llmProviderMock1: sinon.SinonStubbedInstance<LLMProvider>;
  let llmProviderMock2: sinon.SinonStubbedInstance<LLMProvider>;
  let modelServiceMock: sinon.SinonStubbedInstance<ModelService>;
  let speechProviderFactoryMock: sinon.SinonStubbedInstance<SpeechProviderFactory>;
  let service: ModelAppServiceImpl;
  let logger: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    embeddingServiceMock = sandbox.createStubInstance(EmbeddingServiceImpl);
    imageServiceMock = sandbox.createStubInstance(ImageServiceImpl);
    videoServiceMock = sandbox.createStubInstance(VideoServiceImpl);
    music = new MusicProviderRegistry();
    llmProviderMock1 = sandbox.createStubInstance(OpenAILLMProvider);
    llmProviderMock2 = sandbox.createStubInstance(AzureLLMProvider);
    modelServiceMock = {
      getDefaultModel: sandbox.stub().returns("openai/gpt-5.6-terra"),
    } as unknown as sinon.SinonStubbedInstance<ModelService>;
    speechProviderFactoryMock = sandbox.createStubInstance(SpeechProviderFactory);
    speechProviderFactoryMock.listSpeechToTextModels.returns([]);
    speechProviderFactoryMock.listTextToSpeechModels.returns([]);

    logger = sandbox.createStubInstance(WinstonLoggerService);
    service = new ModelAppServiceImpl(
      embeddingServiceMock,
      imageServiceMock,
      videoServiceMock,
      [llmProviderMock1, llmProviderMock2],
      modelServiceMock,
      speechProviderFactoryMock,
      logger,
      music,
    );
  });

  it("returns the configured default model", () => {
    expect(service.getDefaultModel()).to.equal("openai/gpt-5.6-terra");
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("getModels", () => {
    it("should return all models when no type is specified", async () => {
      const llmModels: LLMInfoDto[] = [
        { id: "llm1", providerModel: "gpt-4", displayName: "GPT-4", provider: "openai", type: "llm", defaultSettings: undefined, maxContextLength: undefined, maxOutputTokens: undefined }
      ];
      const embeddingModels: EmbeddingModelInfo[] = [
        { id: "embed1", providerModel: "ada", displayName: "Ada", provider: "openai", type: "embedding", dimension: 1536 }
      ];
      const imageModels: ImageGenerationModelInfo[] = [
        { id: "img1", providerModel: "dalle", displayName: "DALL-E", provider: "openai", type: "image" }
      ];
      const videoModels: VideoGenerationModelInfo[] = [
        { id: "vid1", providerModel: "sora", displayName: "Sora", provider: "openai", type: "video" }
      ];
      const speechToTextModels: SpeechToTextModelInfo[] = [
        { id: "openai/gpt-4o-transcribe", providerModel: "gpt-4o-transcribe", displayName: "GPT-4o Transcribe", provider: "openai", type: "speech_to_text" },
      ];
      const textToSpeechModels: TextToSpeechModelInfo[] = [
        { id: "openai/gpt-4o-mini-tts", providerModel: "gpt-4o-mini-tts", displayName: "GPT-4o Mini TTS", provider: "openai", type: "text_to_speech" },
      ];

      llmProviderMock1.getModels.resolves([llmModels[0]]);
      llmProviderMock2.getModels.resolves([]);
      embeddingServiceMock.getModels.resolves(embeddingModels);
      imageServiceMock.getModels.resolves(imageModels);
      videoServiceMock.getModels.resolves(videoModels);
      speechProviderFactoryMock.listSpeechToTextModels.returns(speechToTextModels);
      speechProviderFactoryMock.listTextToSpeechModels.returns(textToSpeechModels);

      const result = await service.getModels();

      expect(result).to.deep.include.members([
        llmModels[0],
        embeddingModels[0],
        imageModels[0],
        videoModels[0],
        speechToTextModels[0],
        textToSpeechModels[0],
      ]);
    });

    it("returns other categories if an entire registry fails", async () => {
      llmProviderMock1.getModels.resolves([]);
      llmProviderMock2.getModels.resolves([]);
      embeddingServiceMock.getModels.rejects(new Error("sensitive registry failure"));
      imageServiceMock.getModels.returns([]);
      const video: VideoGenerationModelInfo = {
        id: "video/test", providerModel: "test", displayName: "Test", provider: "Test", type: "video",
      };
      videoServiceMock.getModels.returns([video]);

      expect(await service.getModels()).to.deep.equal([video]);
      sinon.assert.calledWith(logger.warn, "Model catalog category is unavailable", { category: "embedding" });
      expect(JSON.stringify(logger.warn.args)).not.to.include("sensitive registry failure");
    });

    it("lists video models without contacting language model providers", async () => {
      const video: VideoGenerationModelInfo = {
        id: "video/test", providerModel: "test", displayName: "Test", provider: "Test", type: "video",
      };
      videoServiceMock.getModels.resolves([video]);
      expect(await service.getModels("video")).to.deep.equal([video]);
      expect(llmProviderMock1.getModels.called).to.equal(false);
      expect(llmProviderMock2.getModels.called).to.equal(false);
    });

    it("exposes music capabilities only to clients requesting the music catalog", async () => {
      expect(await service.getModels("music")).to.deep.equal([]);

      const track: MusicGenerationModelInfo = {
        id: "fixture/song", provider: "fixture", providerModel: "song", displayName: "Song", type: "music",
        capabilities: {
          formats: ["mp3", "wav"], audioReference: true, editing: true,
          minReferenceSeconds: 3, maxReferenceSeconds: 307, maxReferenceBytes: 67108864, uploadPartBytes: 8388608,
        },
      };
      const getModels = sandbox.stub().returns([track]);
      music.register({ id: track.provider, getModels, generateMusic: sandbox.stub() });

      expect(await service.getModels("music")).to.deep.equal([track]);
      sinon.assert.notCalled(llmProviderMock1.getModels);
      sinon.assert.notCalled(llmProviderMock2.getModels);
      sinon.assert.notCalled(speechProviderFactoryMock.listTextToSpeechModels);
      sinon.assert.notCalled(videoServiceMock.getModels);

      llmProviderMock1.getModels.resolves([]);
      llmProviderMock2.getModels.resolves([]);
      embeddingServiceMock.getModels.resolves([]);
      imageServiceMock.getModels.resolves([]);
      videoServiceMock.getModels.resolves([]);

      expect(await service.getModels()).to.deep.equal([]);
      sinon.assert.calledOnce(getModels);
    });

    it("should filter speech models by type", async () => {
      const speechModel: SpeechToTextModelInfo = {
        id: "groq/whisper-large-v3",
        providerModel: "whisper-large-v3",
        displayName: "Whisper Large v3",
        provider: "groq",
        type: "speech_to_text",
      };
      llmProviderMock1.getModels.resolves([]);
      llmProviderMock2.getModels.resolves([]);
      embeddingServiceMock.getModels.resolves([]);
      imageServiceMock.getModels.resolves([]);
      videoServiceMock.getModels.resolves([]);
      speechProviderFactoryMock.listSpeechToTextModels.returns([speechModel]);

      expect(await service.getModels("speech_to_text")).to.deep.equal([speechModel]);
      sinon.assert.notCalled(llmProviderMock1.getModels);
      sinon.assert.notCalled(speechProviderFactoryMock.listTextToSpeechModels);
    });

    it("should filter models by type", async () => {
      const llmModels: LLMInfoDto[] = [
        { id: "llm1", providerModel: "gpt-4", displayName: "GPT-4", provider: "openai", type: "llm", defaultSettings: undefined, maxContextLength: undefined, maxOutputTokens: undefined }
      ];
      const embeddingModels: EmbeddingModelInfo[] = [
        { id: "embed1", providerModel: "ada", displayName: "Ada", provider: "openai", type: "embedding", dimension: 1536 }
      ];

      llmProviderMock1.getModels.resolves([llmModels[0]]);
      llmProviderMock2.getModels.resolves([]);
      embeddingServiceMock.getModels.resolves(embeddingModels);
      imageServiceMock.getModels.resolves([]);
      videoServiceMock.getModels.resolves([]);

      const result = await service.getModels("embedding");

      expect(result).to.deep.equal([embeddingModels[0]]);
    });
  });

  describe("getLLMModels", () => {
    const healthy = {
      id: "openai/healthy", provider: "OpenAI", providerModel: "healthy", displayName: "Healthy",
      type: "llm", supportedReasoningEfforts: ["low", "high"],
    } satisfies LLMInfoDto;

    it("keeps chat options and reasoning efforts when another provider rejects discovery", async () => {
      Object.defineProperty(llmProviderMock1, "id", { value: "amazon" });
      llmProviderMock1.getModels.rejects(createAIExecutionFailure("provider_authentication_failed"));
      llmProviderMock2.getModels.resolves([healthy]);

      expect(await service.getModels("llm")).to.deep.equal([LLMInfoMapper.toDto(healthy)]);
      sinon.assert.calledWith(logger.warn, "Model catalog provider is unavailable", {
        provider: "amazon",
        code: "provider_authentication_failed",
      });
      sinon.assert.notCalled(embeddingServiceMock.getModels);
      sinon.assert.notCalled(imageServiceMock.getModels);
      sinon.assert.notCalled(videoServiceMock.getModels);
      sinon.assert.notCalled(speechProviderFactoryMock.listSpeechToTextModels);
      sinon.assert.notCalled(speechProviderFactoryMock.listTextToSpeechModels);
    });

    it("isolates synchronous provider failures and retries on the next listing", async () => {
      llmProviderMock1.getModels.onFirstCall().throws(new Error("private upstream response"));
      llmProviderMock1.getModels.onSecondCall().resolves([healthy]);
      llmProviderMock2.getModels.resolves([]);
      expect(await service.getLLMModels()).to.deep.equal([]);
      expect(JSON.stringify(logger.warn.args)).not.to.include("private upstream response");
      expect((await service.getLLMModels()).map(model => model.id)).to.deep.equal([healthy.id]);
    });

    it("bounds how long a stalled provider can hold up the whole list", async () => {
      const clock = sandbox.useFakeTimers();
      llmProviderMock1.getModels.returns(new Promise(() => {}));
      llmProviderMock2.getModels.resolves([healthy]);
      const result = service.getLLMModels();
      await clock.tickAsync(15_000);
      expect((await result).map(model => model.id)).to.deep.equal([healthy.id]);
      expect(clock.countTimers()).to.equal(0);
    });

    it("should get LLM models", async () => {
      const llmModels: LLMInfoDto[] = [
        { id: "llm1", providerModel: "gpt-4", displayName: "GPT-4", provider: "openai", type: "llm", defaultSettings: undefined, maxContextLength: undefined, maxOutputTokens: undefined }
      ];
      llmProviderMock1.getModels.resolves([llmModels[0]]);
      llmProviderMock2.getModels.resolves([]);

      const result = await service.getLLMModels();
      expect(result).to.deep.equal([llmModels[0]]);
    });
  });

  describe("getEmbeddingModels", () => {
    it("should get embedding models", async () => {
      const embeddingModels: EmbeddingModelInfo[] = [
        { id: "embed1", providerModel: "ada", displayName: "Ada", provider: "openai", type: "embedding", dimension: 1536 }
      ];
      embeddingServiceMock.getModels.resolves(embeddingModels);

      const result = await service.getEmbeddingModels();
      expect(result).to.deep.equal(embeddingModels);
    });
  });

  describe("getImageModels", () => {
    it("should get image models", async () => {
      const imageModels: ImageGenerationModelInfo[] = [
        { id: "img1", providerModel: "dalle", displayName: "DALL-E", provider: "openai", type: "image" }
      ];
      imageServiceMock.getModels.resolves(imageModels);

      const result = await service.getImageModels();
      expect(result).to.deep.equal(imageModels);
    });
  });

  describe("getVideoModels", () => {
    it("should get video models", async () => {
      const videoModels: VideoGenerationModelInfo[] = [
        { id: "vid1", providerModel: "sora", displayName: "Sora", provider: "openai", type: "video" }
      ];
      videoServiceMock.getModels.resolves(videoModels);

      const result = await service.getVideoModels();
      expect(result).to.deep.equal(videoModels);
    });
  });
});
