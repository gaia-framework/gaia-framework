import { AppError } from '../../../../shared/types/errorTypes.js';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../di/types.js';
import { LLMProviderRegistry } from '../../../domain/ports/ai/llm/LLMProviderRegistry.js';
import { LLMProvider } from '../../../domain/ports/ai/llm/LLMProvider.js';

@injectable()
export class LLMProviderRegistryImpl implements LLMProviderRegistry {
  private providerMap: Map<string, LLMProvider> | undefined = undefined;

  constructor(
    @inject(CoreTypes.LLMProviderFactory) private readonly getAllProviders: () => LLMProvider[],
  ) {
  }

  private resolveProviderMap(): Map<string, LLMProvider> {
    if (!this.providerMap) {
      const providers = this.getAllProviders();
      this.providerMap = new Map(providers.map(provider => [provider.id, provider]));
    }
    return this.providerMap;
  }

  getProvider(identifier: string): LLMProvider {
    const provider = this.resolveProviderMap().get(identifier);
    if (!provider) {
      throw new AppError(422, `No LLM provider found for identifier: ${identifier}`, { code: "run_model_unavailable" });
    }
    return provider;
  }

  async getLlmProviderForModel(model: string): Promise<LLMProvider> {
    const modelIdentifier = model.split('/')[0];
    
    const llmProvider = this.getProvider(modelIdentifier);
    if (!(await llmProvider?.isValidModel(model))) {
      throw new AppError(422, `No valid LLM provider found for model: ${model}`, { code: "run_model_unavailable" });
    }
  
    return llmProvider;
  }
}