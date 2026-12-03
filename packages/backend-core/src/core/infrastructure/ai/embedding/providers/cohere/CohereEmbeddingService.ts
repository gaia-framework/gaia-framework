import { injectable, inject } from "inversify";
import { EmbeddingModelInfo, EmbeddingModelConfig } from "../../../../../domain/models/embeddings/EmbeddingModelInfo.js";
import type { CohereClient } from "cohere-ai";
import { ConfigService } from "@gaia-framework/config";
import { TextEmbeddingChunk } from "../../../../../domain/models/embeddings/TextEmbedding.js";
import { EmbeddingModelProvider } from "../../../../../domain/ports/services/index.js";
import CoreTypes from "../../../../di/types.js";
import { EmbeddingRequest, EmbeddingResult, createEmbeddingSpace, DEFAULT_EMBEDDING_PROFILE } from "../../../../../domain/models/embeddings/EmbeddingProfile.js";
import { EmbeddingFailure } from "../../../../../domain/models/embeddings/EmbeddingFailure.js";
import { mapEmbeddingProviderFailure } from "../../EmbeddingProviderFailureMapper.js";
import { CohereClientLoader } from "../../../cohere/CohereClientLoader.js";

@injectable()
export class CohereEmbeddingService implements EmbeddingModelProvider {
  readonly id: string = 'cohere';
  readonly enabled: boolean;

  private readonly clientLoader?: CohereClientLoader<CohereClient>;
  private readonly embeddingModels: EmbeddingModelConfig[] = [
    {
      name: "embed-v4.0",
      defaultDimension: 1536,
      supportedDimensions: [256, 512, 1024, 1536],
      modalities: ["text", "image", "multimodal"],
    }
  ];

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.enabled = this.configService.getOptionalBoolean("ai.embeddings.providers.cohere.enabled")
      ?? this.configService.getOptionalBoolean("ai.llm.providers.cohere.enabled")
      ?? false;
    const token = this.configService.getOptionalString("ai.embeddings.providers.cohere.apiKey")?.trim()
      || this.configService.getOptionalString("ai.llm.providers.cohere.apiKey")?.trim();
    this.clientLoader = this.enabled && token
      ? new CohereClientLoader(({ CohereClient }) => new CohereClient({ token }))
      : undefined;
  }

  async embed(request: EmbeddingRequest): Promise<readonly EmbeddingResult[]> {
    if (!this.enabled) throw new EmbeddingFailure("embedding_configuration_error", "Cohere embeddings are not enabled.", false);
    if (!this.clientLoader) throw new EmbeddingFailure("embedding_configuration_error", "Cohere embeddings are not configured.", false);
    if (!this.isValidModel(request.space.providerModel)) throw new EmbeddingFailure("embedding_configuration_error", "The configured Cohere embedding model is not supported.", false);
    try {
      const client = await this.clientLoader.getClient(request.abortSignal);
      const response = await client.v2.embed({
        texts: [request.text],
        model: request.space.providerModel,
        inputType: request.purpose === "query" ? "search_query" : "search_document",
        embeddingTypes: ["float"],
        outputDimension: request.space.dimension,
      }, { abortSignal: request.abortSignal });
      const vector = response.embeddings.float?.[0];
      if (!vector) throw new EmbeddingFailure("embedding_invalid_response", "Cohere returned an invalid embedding response.", true);
      return [{ text: request.text, embedding: vector, chunkIndex: 0, space: request.space }];
    } catch (error) {
      throw mapEmbeddingProviderFailure(error);
    }
  }

  async createEmbedding(text: string, model?: string): Promise<TextEmbeddingChunk[]> {
    const defaultModel = "embed-v4.0";
    const modelToUse = (model && this.embeddingModels.some(m => m.name === model)) ? model : defaultModel;
    const modelInfo = this.embeddingModels.find(candidate => candidate.name === modelToUse)!;
    const space = createEmbeddingSpace({ ...DEFAULT_EMBEDDING_PROFILE, model: `cohere/${modelToUse}`, dimension: modelInfo.defaultDimension });
    const [result] = await this.embed({ text, space, purpose: "document" });
    const embeddingChunks = [
      {
        chunkIndex: 0,
        text: text,
        embedding: [...result.embedding],
        model: `cohere/${modelToUse}`,
        dimension: space.dimension,
        embeddingSpaceKey: space.key,
      }
    ]
    return embeddingChunks;

  }

  getEmbeddingModels(): EmbeddingModelInfo[] {
    return this.embeddingModels.map((model) => {
      return {
        id: `cohere/${model.name}`,
        providerModel: model.name,
        displayName: model.name,
        defaultDimension: model.defaultDimension,
        supportedDimensions: model.supportedDimensions,
        modalities: model.modalities,
        supportedPurposes: ["document", "query"],
        dimension: model.defaultDimension,
        provider: "cohere",
        type: 'embedding',
      }
    });
  }

  isValidModel(model: string): boolean {
    return this.embeddingModels.some(m => m.name === model);
  }
}
