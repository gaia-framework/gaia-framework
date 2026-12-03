import { LLMProvider } from "./LLMProvider.js";

/**
 * Interface for a registry that manages and provides access to LLM (Large Language Model) providers.
 */
export interface LLMProviderRegistry {
  /**
   * Retrieves an LLM provider based on the provided identifier.
   *
   * @param identifier - A unique string that identifies the LLM provider.
   * @returns The LLM provider associated with the given identifier.
   */
  getProvider(identifier: string): LLMProvider;

  getLlmProviderForModel(model: string): Promise<LLMProvider>;
}