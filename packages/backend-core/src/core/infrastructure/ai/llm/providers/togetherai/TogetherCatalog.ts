import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { z } from 'zod';
import CoreTypes from '../../../../di/types.js';
import type { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';
import { AIExecutionFailure, createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';

export const TOGETHER_BASE_URL = 'https://api.together.ai/v1';
export const TOGETHER_LLM_CONFIG = 'ai.llm.providers.togetherai';

const routes = new Set([
  'zai-org/GLM-5.2',
  'zai-org/GLM-5.3',
  'zai-org/GLM-5.3-Flash',
  'deepseek-ai/DeepSeek-V4.1-Flash-1017',
  'moonshotai/Kimi-K3.1-Pro',
]);

const entry = z.object({
  id: z.string(),
  type: z.literal('chat'),
  display_name: z.string().trim().min(1),
  context_length: z.number().int().min(2048),
});

@injectable()
export class TogetherCatalog {
  private cached?: { expires: number; models: LLMInfo[] };
  private loading?: Promise<LLMInfo[]>;

  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  async getModels(): Promise<LLMInfo[]> {
    const key = this.config.getOptionalString(TOGETHER_LLM_CONFIG + '.apiKey')?.trim();
    if (!this.config.getOptionalBoolean(TOGETHER_LLM_CONFIG + '.enabled') || !key) return [];
    if (this.cached && Date.now() < this.cached.expires) return this.cached.models;

    this.loading ??= this.load(key).finally(() => { this.loading = undefined; });

    return this.loading;
  }

  private async load(key: string): Promise<LLMInfo[]> {
    try {
      const response = await fetch(TOGETHER_BASE_URL + '/models', {
        headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw createAIExecutionFailure(response.status === 401 ? 'provider_authentication_failed'
          : response.status === 403 ? 'provider_access_denied' : 'provider_unavailable');
      }

      const models = new Map<string, LLMInfo>();

      for (const raw of z.array(z.unknown()).parse(await response.json())) {
        const parsed = entry.safeParse(raw);
        if (!parsed.success || !routes.has(parsed.data.id)) continue;

        const row = parsed.data;
        const id = 'togetherai/' + row.id;
        models.set(id, {
          id, providerModel: row.id, displayName: row.display_name, provider: 'Together AI', type: 'llm',
          supportsTools: true, supportsInstructions: true, supportsReasoning: true,
          inputModalities: ['text'], outputModalities: ['text'], maxContextLength: row.context_length,
          defaultSettings: { maxTokens: 4096 },
        });
      }

      const result = [...models.values()];
      this.cached = { models: result, expires: Date.now() + 300_000 };

      return result;
    } catch (error) {
      if (error instanceof AIExecutionFailure && !error.retryable) throw error;
      if (!this.cached) throw createAIExecutionFailure('provider_unavailable');

      this.cached.expires = Date.now() + 30_000;

      return this.cached.models;
    }
  }
}
