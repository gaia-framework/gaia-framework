import { EmbeddingModelInfo } from "../../../models/embeddings/EmbeddingModelInfo.js";
import { TextEmbeddingChunk } from "../../../models/embeddings/TextEmbedding.js";
import { EmbeddingRequest, EmbeddingResult } from "../../../models/embeddings/EmbeddingProfile.js";

/**
 * Interface for embedding model providers.
 * 
 * Implementations of this interface are responsible for generating text embeddings
 * using one or more supported models, and for providing metadata about available models.
 */
export interface EmbeddingModelProvider {
  /**
   * Unique identifier for the embedding model provider.
   */
  readonly id: string;

  readonly enabled: boolean;

  embed(request: EmbeddingRequest): Promise<readonly EmbeddingResult[]>;

  /**
   * Generates embeddings for the given text using the specified model.
   * 
   * @param text - The input text to embed.
   * @param model - (Optional) The model identifier to use for embedding. If not provided, a default model may be used.
   * @returns A promise that resolves to an array of TextEmbeddingChunk objects representing the embedding.
   */
  createEmbedding(text: string, model?: string): Promise<TextEmbeddingChunk[]>;

  /**
   * Returns metadata for all available embedding models supported by this provider.
   * 
   * @returns An array of EmbeddingModelInfo objects describing each model.
   */
  getEmbeddingModels(): EmbeddingModelInfo[];

  /**
   * Checks if the given model identifier is valid and supported by this provider.
   * 
   * @param model - The model identifier to validate.
   * @returns True if the model is valid and supported, false otherwise.
   */
  isValidModel(model: string): boolean;
}
