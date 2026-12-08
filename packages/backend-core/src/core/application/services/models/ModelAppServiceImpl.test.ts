import { expect } from "chai";
import sinon from "sinon";
import { ModelAppServiceImpl } from "./ModelAppServiceImpl.js";
import { EmbeddingService } from "../../../domain/services/memory/EmbeddingService.js";
import { ImageService } from "../../../domain/services/media/ImageService.js";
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
import { SpeechProviderFactory } from "../../../domain/factories/speech/SpeechProviderFactory.js";
import { SpeechToTextModelInfo, TextToSpeechModelInfo } from "../../../domain/models/speech/SpeechModelInfo.js";

describe("ModelAppServiceImpl", () => {
  let embeddingServiceMock: sinon.SinonStubbedInstance<EmbeddingService>;
  let imageServiceMock: sinon.SinonStubbedInstance<ImageService>;
  let videoServiceMock: sinon.SinonStubbedInstance<VideoService>;
  let llmProviderMock1: sinon.SinonStubbedInstance<LLMProvider>;
  let llmProviderMock2: sinon.SinonStubbedInstance<LLMProvider>;
  let modelServiceMock: sinon.SinonStubbedInstance<ModelService>;
  let speechProviderFactoryMock: sinon.SinonStubbedInstance<SpeechProviderFactory>;
  let service: ModelAppServiceImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    embeddingServiceMock = sandbox.createStubInstance(EmbeddingServiceImpl);
    imageServiceMock = sandbox.createStubInstance(ImageServiceImpl);
    videoServiceMock = sandbox.createStubInstance(VideoServiceImpl);
    llmProviderMock1 = sandbox.createStubInstance(OpenAILLMProvider);
    llmProviderMock2 = sandbox.createStubInstance(AzureLLMProvider);
    modelServiceMock = {
      getDefaultModel: sandbox.stub().returns("openai/gpt-5.6-terra"),
    } as unknown as sinon.SinonStubbedInstance<ModelService>;
    speechProviderFactoryMock = sandbox.createStubInstance(SpeechProviderFactory);
    speechProviderFactoryMock.listSpeechToTextModels.returns([]);
    speechProviderFactoryMock.listTextToSpeechModels.returns([]);

    service = new ModelAppServiceImpl(
      embeddingServiceMock,
      imageServiceMock,
      videoServiceMock,
      [llmProviderMock1, llmProviderMock2],
      modelServiceMock,
      speechProviderFactoryMock,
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

    it("lists video models without contacting language model providers", async () => {
      const video: VideoGenerationModelInfo = {
        id: "video/test", providerModel: "test", displayName: "Test", provider: "Test", type: "video",
      };
      videoServiceMock.getModels.resolves([video]);
      expect(await service.getModels("video")).to.deep.equal([video]);
      expect(llmProviderMock1.getModels.called).to.equal(false);
      expect(llmProviderMock2.getModels.called).to.equal(false);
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
