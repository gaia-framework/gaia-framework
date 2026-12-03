import { EmbeddingModelInfo } from "../../../models/embeddings/EmbeddingModelInfo.js";
import { EmbeddingModelProvider } from "./EmbeddingModelProvider.js";

/**
 * Interface for a registry that manages and provides access to Embedding model providers.
 */
export interface EmbeddingProviderRegistry {
  getProvider(identifier: string): EmbeddingModelProvider;

  getProviderForModel(model: string): EmbeddingModelProvider;

  getDefaultProvider(): EmbeddingModelProvider;

  /**
   * Retrieves all available Embedding models.
   * 
   * @returns An array of all available Embedding models.
   */
  getAllModels(): EmbeddingModelInfo[];
}