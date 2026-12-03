import { inject, injectable } from "inversify";
import OpenAI from "openai";
import { EmbeddingModelInfo, EmbeddingModelConfig } from "../../../../../domain/models/embeddings/EmbeddingModelInfo.js";
import { TextEmbeddingChunk } from "../../../../../domain/models/embeddings/TextEmbedding.js";
import CoreTypes from "../../../../di/types.js";
import { EmbeddingModelProvider } from "../../../../../domain/ports/ai/embedding/EmbeddingModelProvider.js";
import { ConfigService } from "@gaia-framework/config";
import { EmbeddingRequest, EmbeddingResult, createEmbeddingSpace, DEFAULT_EMBEDDING_PROFILE } from "../../../../../domain/models/embeddings/EmbeddingProfile.js";
import { EmbeddingFailure } from "../../../../../domain/models/embeddings/EmbeddingFailure.js";
import { mapEmbeddingProviderFailure } from "../../EmbeddingProviderFailureMapper.js";

@injectable()
export class OpenAIEmbeddingService implements EmbeddingModelProvider {
  readonly id: string = 'openai';
  readonly enabled: boolean;

  private readonly embeddingModels: EmbeddingModelConfig[] = [
    {
      name: "text-embedding-3-small",
      defaultDimension: 1536,
      supportedDimensions: [256, 512, 1024, 1536],
      modalities: ["text"],
    },
    {
      name: "text-embedding-3-large",
      defaultDimension: 3072,
      supportedDimensions: [256, 512, 1024, 1536, 3072],
      modalities: ["text"],
    }
  ];

  constructor(
    @inject(CoreTypes.OpenAI) private readonly openai: OpenAI,
    @inject(CoreTypes.ConfigService) configService: ConfigService,
  ) {
    this.enabled = configService.getOptionalBoolean("ai.embeddings.providers.openai.enabled")
      ?? configService.getOptionalBoolean("ai.llm.providers.openai.enabled")
      ?? false;
  }

  async embed(request: EmbeddingRequest): Promise<readonly EmbeddingResult[]> {
    if (!this.enabled) throw new EmbeddingFailure("embedding_configuration_error", "OpenAI embeddings are not enabled.", false);
    if (!this.isValidModel(request.space.providerModel)) throw new EmbeddingFailure("embedding_configuration_error", "The configured OpenAI embedding model is not supported.", false);
    request.abortSignal?.throwIfAborted();
    try {
      const response = await this.openai.embeddings.create({
        model: request.space.providerModel,
        input: request.text,
        dimensions: request.space.dimension,
        encoding_format: "float",
      }, { signal: request.abortSignal });
      const vector = response.data[0]?.embedding;
      if (!vector) throw new EmbeddingFailure("embedding_invalid_response", "OpenAI returned an invalid embedding response.", true);
      return [{ text: request.text, embedding: vector, chunkIndex: 0, space: request.space }];
    } catch (error) {
      throw mapEmbeddingProviderFailure(error);
    }
  }

  async createEmbedding(text: string, model?: string): Promise<TextEmbeddingChunk[]> {
    const defaultModel = "text-embedding-3-small";
    const modelToUse = (model && this.embeddingModels.some(m => m.name === model.split('/')[1])) ? model.split('/')[1] : defaultModel;
    const modelInfo = this.embeddingModels.find(candidate => candidate.name === modelToUse)!;
    const space = createEmbeddingSpace({ ...DEFAULT_EMBEDDING_PROFILE, model: `openai/${modelToUse}`, dimension: modelInfo.defaultDimension });
    const [result] = await this.embed({ text, space, purpose: "document" });
    return [{
      chunkIndex: 0,
      text,
      embedding: [...result.embedding],
      model: `openai/${modelToUse}`,
      dimension: space.dimension,
      embeddingSpaceKey: space.key,
    }];
  }

  getEmbeddingModels(): EmbeddingModelInfo[] {
    return this.embeddingModels.map((model) => {
      return {
        id: `openai/${model.name}`,
        providerModel: model.name,
        displayName: model.name,
        defaultDimension: model.defaultDimension,
        supportedDimensions: model.supportedDimensions,
        modalities: model.modalities,
        supportedPurposes: ["document", "query"],
        dimension: model.defaultDimension,
        provider: "openai",
        type: 'embedding',
      }
    });
  }

  isValidModel(model: string): boolean {
    return this.embeddingModels.some(m => m.name === model);
  }
}
