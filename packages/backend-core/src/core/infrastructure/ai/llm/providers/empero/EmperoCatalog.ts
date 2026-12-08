import { z } from 'zod';
import type { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';
import { createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';

export const EMPERO_API_URL = 'https://api.empero.org/v1';

const row = z.object({
  id: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  name: z.string().optional(),
  kind: z.literal('chat'),
  input_modalities: z.array(z.string()),
  supports_tools: z.boolean().optional(),
  supports_reasoning: z.boolean().optional(),
  context_length: z.number().int().positive().nullish(),
  max_output_tokens: z.number().int().positive().nullish(),
});

export function parseEmperoCatalog(payload: unknown): LLMInfo[] {
  const { data } = z.object({ data: z.array(z.unknown()) }).parse(payload);
  const models = new Map<string, LLMInfo>();
  for (const item of data) {
    const result = row.safeParse(item);
    if (!result.success || !result.data.input_modalities.includes('text')) continue;
    const model = result.data;
    const id = model.id.startsWith('empero/') ? model.id : 'empero/' + model.id;
    models.set(id, {
      id, provider: 'Empero', providerModel: model.id, displayName: model.name || model.id,
      type: 'llm', supportsInstructions: true, supportsTools: model.supports_tools === true,
      supportsReasoning: model.supports_reasoning === true,
      inputModalities: model.input_modalities.includes('image') ? ['text', 'image'] : ['text'],
      outputModalities: ['text'], maxContextLength: model.context_length ?? undefined,
      maxOutputTokens: model.max_output_tokens ?? undefined,
    });
  }
  return [...models.values()];
}

export class EmperoCatalog {
  private cached?: { models: LLMInfo[]; until: number };
  private loading?: Promise<LLMInfo[]>;

  constructor(private readonly baseURL: string) {}

  async list(): Promise<LLMInfo[]> {
    if (this.cached && Date.now() < this.cached.until) return this.cached.models;

    this.loading ??= this.refresh().finally(() => { this.loading = undefined; });

    return this.loading;
  }

  private async refresh(): Promise<LLMInfo[]> {
    try {
      // Empero's catalog is public. Only inference requests need the key.
      const response = await fetch(this.baseURL + '/models', { redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (!response.ok) {
        await response.body?.cancel();
        throw createAIExecutionFailure('provider_unavailable');
      }

      const models = parseEmperoCatalog(await response.json());
      this.cached = { models, until: Date.now() + 300_000 };

      return models;
    } catch {
      if (!this.cached) throw createAIExecutionFailure('provider_unavailable');

      this.cached.until = Date.now() + 30_000;

      return this.cached.models;
    }
  }
}
