import { collectProviderModels } from '../../../domain/services/models/ProviderCatalog.js';
import type { LoggerService } from '../../../domain/ports/services/LoggerService.js';
import { inject, injectable, multiInject, optional } from 'inversify';
import TYPES from '../../di/types.js';
import { EmbeddingModelInfo } from '../../../domain/models/embeddings/EmbeddingModelInfo.js';
import { EmbeddingProviderRegistry } from '../../../domain/ports/ai/embedding/EmbeddingProviderRegistry.js';
import { EmbeddingModelProvider } from '../../../domain/ports/ai/embedding/EmbeddingModelProvider.js';

@injectable()
export class EmbeddingProviderRegistryImpl implements EmbeddingProviderRegistry {
  private readonly providerMap: Map<string, EmbeddingModelProvider>;

  private readonly defaultServiceIdentifier = 'openai';

  constructor(
    @multiInject(TYPES.EmbeddingModelProvider) embeddingModelProviders: EmbeddingModelProvider[],
    @inject(TYPES.LoggerService) @optional() private readonly logger?: LoggerService,
  ) {
    this.providerMap = new Map<string, EmbeddingModelProvider>();
    for (const provider of embeddingModelProviders) {
      this.providerMap.set(provider.id, provider);
    }
  }

  public getProvider(identifier: string): EmbeddingModelProvider {
    const provider = this.providerMap.get(identifier);
    if (!provider) {
      throw new Error(`No embedding provider found for identifier: ${identifier}`);
    }
    return provider;
  }

  public getProviderForModel(model: string): EmbeddingModelProvider {
    let providerPrefix = model.split('/')[0];
    const provider = this.getProvider(providerPrefix);
    return provider;
  }

  public getDefaultProvider(): EmbeddingModelProvider {
    return this.getProvider(this.defaultServiceIdentifier);
  }

  public getAllModels(): EmbeddingModelInfo[] {
    return collectProviderModels(
      this.providerMap.values(),
      provider => provider.enabled ? provider.getEmbeddingModels() : [],
      this.logger,
    );
  }
}
