import { injectable, inject } from "inversify";
import { EmbeddingModelInfo, EmbeddingModelConfig } from "../../../../../domain/models/embeddings/EmbeddingModelInfo.js";
import { ConfigService } from "@gaia-framework/config";
import { TextEmbeddingChunk } from "../../../../../domain/models/embeddings/TextEmbedding.js";
import { EmbeddingModelProvider } from "../../../../../domain/ports/services/index.js";
import { GoogleGenAI } from "@google/genai";
import CoreTypes from "../../../../di/types.js";
import { EmbeddingRequest, EmbeddingResult, createEmbeddingSpace, DEFAULT_EMBEDDING_PROFILE } from "../../../../../domain/models/embeddings/EmbeddingProfile.js";
import { EmbeddingFailure } from "../../../../../domain/models/embeddings/EmbeddingFailure.js";
import { mapEmbeddingProviderFailure } from "../../EmbeddingProviderFailureMapper.js";

@injectable()
export class GoogleAIEmbeddingService implements EmbeddingModelProvider {
  readonly id: string = 'google';
  readonly enabled: boolean;

  private readonly client?: GoogleGenAI;
  private readonly embeddingModels: EmbeddingModelConfig[] = [
    {
      name: "gemini-embedding-001",
      defaultDimension: 3072,
      supportedDimensions: [768, 1536, 3072],
      modalities: ["text"],
    },
    {
      name: "gemini-embedding-2",
      defaultDimension: 3072,
      supportedDimensions: [768, 1536, 3072],
      modalities: ["text", "image", "multimodal"],
    }
  ];

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.enabled = this.configService.getOptionalBoolean("ai.embeddings.providers.google.enabled") ?? false;
    const apiKey = this.configService.getOptionalString("ai.embeddings.providers.google.apiKey")?.trim();
    this.client = this.enabled && apiKey ? new GoogleGenAI({ apiKey }) : undefined;
  }

  async embed(request: EmbeddingRequest): Promise<readonly EmbeddingResult[]> {
    if (!this.enabled) throw new EmbeddingFailure("embedding_configuration_error", "Google embeddings are not enabled.", false);
    if (!this.client) throw new EmbeddingFailure("embedding_configuration_error", "Google embeddings are not configured.", false);
    if (!this.isValidModel(request.space.providerModel)) throw new EmbeddingFailure("embedding_configuration_error", "The configured Google embedding model is not supported.", false);
    const isEmbedding2 = request.space.providerModel === "gemini-embedding-2";
    const text = isEmbedding2
      ? `${request.purpose === "query" ? request.space.queryProfile : request.space.documentProfile}: ${request.text}`
      : request.text;
    try {
      const response = await this.client.models.embedContent({
        model: request.space.providerModel,
        contents: text,
        config: {
          outputDimensionality: request.space.dimension,
          ...(isEmbedding2 ? {} : { taskType: request.purpose === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT" }),
          abortSignal: request.abortSignal,
        },
      });
      const vector = response.embeddings?.[0]?.values;
      if (!vector) throw new EmbeddingFailure("embedding_invalid_response", "Google returned an invalid embedding response.", true);
      return [{ text: request.text, embedding: vector, chunkIndex: 0, space: request.space }];
    } catch (error) {
      throw mapEmbeddingProviderFailure(error);
    }
  }

  async createEmbedding(
    text: string,
    model?: string,
  ): Promise<TextEmbeddingChunk[]> {
    const defaultModel = "gemini-embedding-001";
    const modelToUse = (model && this.embeddingModels.some(m => m.name === model)) ? model : defaultModel;
    const modelInfo = this.embeddingModels.find(candidate => candidate.name === modelToUse)!;
    const space = createEmbeddingSpace({ ...DEFAULT_EMBEDDING_PROFILE, model: `google/${modelToUse}`, dimension: modelInfo.defaultDimension });
    const [result] = await this.embed({ text, space, purpose: "document" });

    const embeddingChunks = [
      {
        chunkIndex: 0,
        text: text,
        embedding: [...result.embedding],
        model: `google/${modelToUse}`,
        dimension: space.dimension,
        embeddingSpaceKey: space.key,
      }
    ];
    return embeddingChunks;
  }

  getEmbeddingModels(): EmbeddingModelInfo[] {
    return this.embeddingModels.map((model) => {
      return {
        id: `google/${model.name}`,
        providerModel: model.name,
        displayName: model.name,
        defaultDimension: model.defaultDimension,
        supportedDimensions: model.supportedDimensions,
        modalities: model.modalities,
        supportedPurposes: ["document", "query"],
        dimension: model.defaultDimension,
        provider: "google",
        type: 'embedding',
      }
    });
  }

  isValidModel(model: string): boolean {
    return this.embeddingModels.some(m => m.name === model);
  }
}
