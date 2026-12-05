import { injectable, inject } from "inversify";
import { EmbeddingModelInfo, EmbeddingModelConfig } from "../../../../../domain/models/embeddings/EmbeddingModelInfo.js";
import { ConfigService } from "@gaia-framework/config";
import { TextEmbeddingChunk } from "../../../../../domain/models/embeddings/TextEmbedding.js";
import { EmbeddingModelProvider } from "../../../../../domain/ports/services/index.js";
import type { GoogleGenAI } from "@google/genai";
import CoreTypes from "../../../../di/types.js";
import { EmbeddingRequest, EmbeddingResult, createEmbeddingSpace, DEFAULT_EMBEDDING_PROFILE } from "../../../../../domain/models/embeddings/EmbeddingProfile.js";
import { EmbeddingFailure } from "../../../../../domain/models/embeddings/EmbeddingFailure.js";
import { mapEmbeddingProviderFailure } from "../../EmbeddingProviderFailureMapper.js";
import { createGoogleGenAiClient, googleGenAiConnection } from "../../../google/GoogleGenAiConnection.js";

// Google Cloud's embedding availability table lists regional endpoints for 001.
// The global endpoint also serves this model. Embedding 2 uses global and the US/EU multi-regions.
const VERTEX_EMBEDDING_001_LOCATIONS = new Set([
  "global", "us-west1", "us-west4", "us-central1", "us-east1", "us-east4", "us-east5", "us-south1",
  "northamerica-northeast1", "southamerica-east1", "europe-west2", "europe-west1", "europe-west4",
  "europe-west6", "europe-west3", "europe-north1", "europe-central2", "europe-west8", "europe-southwest1",
  "europe-west9", "asia-south1", "asia-southeast1", "asia-east2", "asia-east1", "asia-northeast1",
  "australia-southeast1", "asia-northeast3", "me-west1", "me-central1", "me-central2",
]);

@injectable()
export class GoogleAIEmbeddingService implements EmbeddingModelProvider {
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
    @inject(CoreTypes.ConfigService) configService: ConfigService,
    readonly id: "google" | "vertex" = "google"
  ) {
    this.enabled = configService.getOptionalBoolean('ai.embeddings.providers.' + id + '.enabled') ?? false;
    if (!this.enabled) return;
    if (id === "vertex") {
      const connection = googleGenAiConnection(configService, id);
      if (connection.kind !== "vertex") throw new Error("Vertex embeddings require a Cloud project.");

      const location = configService.getOptionalString("ai.embeddings.providers.vertex.location")?.trim() || connection.location;
      this.client = createGoogleGenAiClient({ ...connection, location });
      this.embeddingModels = this.embeddingModels.filter(model => model.name === "gemini-embedding-001"
        ? VERTEX_EMBEDDING_001_LOCATIONS.has(location)
        : ["global", "us", "eu"].includes(location));
    } else {
      const apiKey = configService.getOptionalString("ai.embeddings.providers.google.apiKey")?.trim();
      if (apiKey) this.client = createGoogleGenAiClient({ kind: "developer", apiKey });
    }
  }

  async embed(request: EmbeddingRequest): Promise<readonly EmbeddingResult[]> {
    if (!this.enabled) throw new EmbeddingFailure("embedding_configuration_error", "Google embeddings are not enabled.", false);
    if (!this.client) throw new EmbeddingFailure("embedding_configuration_error", "Google embeddings are not configured.", false);
    if (request.space.provider !== this.id || !this.isValidModel(request.space.providerModel)) throw new EmbeddingFailure("embedding_configuration_error", "The configured Google embedding model is not supported.", false);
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
    const selected = this.embeddingModels.find(candidate => candidate.name === model);
    const modelInfo = selected ?? (this.id === "google" || !model ? this.embeddingModels[0] : undefined);
    if (!modelInfo) throw new EmbeddingFailure("embedding_configuration_error", "The requested embedding model is unavailable at this location.", false);

    const modelToUse = modelInfo.name;
    const space = createEmbeddingSpace({ ...DEFAULT_EMBEDDING_PROFILE, model: `${this.id}/${modelToUse}`, dimension: modelInfo.defaultDimension });
    const [result] = await this.embed({ text, space, purpose: "document" });

    const embeddingChunks = [
      {
        chunkIndex: 0,
        text: text,
        embedding: [...result.embedding],
        model: `${this.id}/${modelToUse}`,
        dimension: space.dimension,
        embeddingSpaceKey: space.key,
      }
    ];
    return embeddingChunks;
  }

  getEmbeddingModels(): EmbeddingModelInfo[] {
    return this.embeddingModels.map((model) => {
      return {
        id: `${this.id}/${model.name}`,
        providerModel: model.name,
        displayName: model.name,
        defaultDimension: model.defaultDimension,
        supportedDimensions: model.supportedDimensions,
        modalities: model.modalities,
        supportedPurposes: ["document", "query"],
        dimension: model.defaultDimension,
        provider: this.id,
        type: 'embedding',
      }
    });
  }

  isValidModel(model: string): boolean {
    return this.embeddingModels.some(m => m.name === model);
  }
}
