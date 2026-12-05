import { z } from 'zod';
import type { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';
import {
  AIExecutionFailure,
  createAIExecutionFailure,
} from '../../../../../domain/errors/AIExecutionFailure.js';

const catalog = z.object({ data: z.array(z.unknown()) });
const entry = z.object({ id: z.string().regex(/^[\w][\w.-]*\/[\w][\w.-]*$/) });

// Discovery lists routes but doesn't report function-calling capabilities.
const functionModels = new Set(['anthropic/claude-haiku-5-5', 'openai/gpt-6-luna']);

export function parsePerplexityModels(payload: unknown): LLMInfo[] {
  const models = new Map<string, LLMInfo>();

  for (const row of catalog.parse(payload).data) {
    const model = entry.safeParse(row);
    if (!model.success) {
      continue;
    }

    const providerModel = model.data.id;
    const id = 'perplexity/' + providerModel;

    models.set(id, {
      id,
      providerModel,
      displayName: providerModel,
      provider: 'Perplexity',
      type: 'llm',
      supportsInstructions: true,
      supportsTools: functionModels.has(providerModel),
      inputModalities: ['text'],
      outputModalities: ['text'],
    });
  }

  return [...models.values()];
}

export class PerplexityCatalog {
  private cached?: { models: LLMInfo[]; until: number };
  private loading?: Promise<LLMInfo[]>;

  async list(baseURL: string, apiKey: string): Promise<LLMInfo[]> {
    if (this.cached && Date.now() < this.cached.until) return this.cached.models;

    this.loading ??= this.refresh(baseURL, apiKey).finally(() => {
      this.loading = undefined;
    });

    return this.loading;
  }

  private async refresh(baseURL: string, apiKey: string): Promise<LLMInfo[]> {
    try {
      const response = await fetch(baseURL + '/models', {
        headers: { Authorization: 'Bearer ' + apiKey },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });

      if (!response.ok) {
        await response.body?.cancel();

        if (response.status === 401) throw createAIExecutionFailure('provider_authentication_failed');
        if (response.status === 403) throw createAIExecutionFailure('provider_access_denied');
        throw createAIExecutionFailure('provider_unavailable');
      }

      const models = parsePerplexityModels(await response.json());
      this.cached = { models, until: Date.now() + 300_000 };

      return models;
    } catch (error) {
      if (error instanceof AIExecutionFailure && !error.retryable) {
        this.cached = undefined;
        throw error;
      }

      if (!this.cached) throw createAIExecutionFailure('provider_unavailable');

      this.cached.until = Date.now() + 30_000;
      return this.cached.models;
    }
  }
}
