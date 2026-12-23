import { z } from 'zod';
import { createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import type { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';

const catalogSchema = z.object({ data: z.array(z.unknown()) });

/** Project-scoped discovery for providers exposing an authenticated OpenAI-style model list. */
export abstract class AuthenticatedModelCatalog {
  private cache?: { models: LLMInfo[]; expiresAt: number };
  private pending?: Promise<LLMInfo[]>;

  constructor(private readonly baseURL: string, private readonly apiKey: string) {}

  protected abstract toModelInfo(item: unknown): LLMInfo | undefined;

  list(): Promise<LLMInfo[]> {
    if (this.cache && Date.now() < this.cache.expiresAt) return Promise.resolve(this.cache.models);
    this.pending ??= this.loadModels().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async loadModels(): Promise<LLMInfo[]> {
    const response = await fetch(this.baseURL + '/models', {
      headers: { Authorization: 'Bearer ' + this.apiKey },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    }).catch(() => { throw createAIExecutionFailure('provider_unavailable'); });

    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) throw createAIExecutionFailure('provider_authentication_failed');
      if (response.status === 403) throw createAIExecutionFailure('provider_access_denied');
      throw createAIExecutionFailure('provider_unavailable');
    }

    const payload = await response.json().catch(() => undefined);
    const result = catalogSchema.safeParse(payload);
    if (!result.success) throw createAIExecutionFailure('provider_unavailable');

    const models = new Map<string, LLMInfo>();
    for (const item of result.data.data) {
      const model = this.toModelInfo(item);
      if (model) models.set(model.id, model);
    }

    const available = [...models.values()];
    this.cache = { models: available, expiresAt: Date.now() + 300_000 };
    return available;
  }
}
