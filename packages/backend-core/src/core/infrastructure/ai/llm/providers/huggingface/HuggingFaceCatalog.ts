import { z } from 'zod';
import type { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';
import { createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';

export const HF_ROUTER_URL = 'https://router.huggingface.co/v1';

const providerSchema = z.object({
  provider: z.string().regex(/^[\w.-]+$/),
  provider_name: z.string().optional(),
  status: z.literal('live'),
  context_length: z.number().int().positive().nullish(),
  max_completion_tokens: z.number().int().positive().nullish(),
  supports_tools: z.boolean().optional(),
});
const modelSchema = z.object({
  id: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  architecture: z.object({ input_modalities: z.array(z.string()), output_modalities: z.array(z.string()) }),
  providers: z.array(z.unknown()),
});

export function parseHuggingFaceCatalog(payload: unknown): LLMInfo[] {
  const { data } = z.object({ data: z.array(z.unknown()) }).parse(payload);
  const routes = new Map<string, LLMInfo>();

  for (const row of data) {
    const model = modelSchema.safeParse(row);
    if (!model.success) continue;

    const { id: repo, architecture, providers } = model.data;
    if (!architecture.input_modalities.includes('text') || !architecture.output_modalities.includes('text')) continue;

    for (const item of providers) {
      const provider = providerSchema.safeParse(item);
      if (!provider.success) continue;

      const route = provider.data;
      const id = `huggingface/${route.provider}/${repo}`;
      routes.set(id, {
        id, provider: 'Hugging Face', providerModel: `${repo}:${route.provider}`,
        displayName: `${repo} (${route.provider_name || route.provider})`, type: 'llm',
        supportsInstructions: true, supportsTools: route.supports_tools === true,
        inputModalities: architecture.input_modalities.includes('image') ? ['text', 'image'] : ['text'],
        outputModalities: ['text'], maxContextLength: route.context_length ?? undefined,
        maxOutputTokens: route.max_completion_tokens ?? undefined,
      });
    }
  }

  return [...routes.values()];
}

export class HuggingFaceCatalog {
  private cached?: { models: LLMInfo[]; until: number };
  private loading?: Promise<LLMInfo[]>;

  async list(): Promise<LLMInfo[]> {
    if (this.cached && Date.now() < this.cached.until) return this.cached.models;

    this.loading ??= this.refresh().finally(() => { this.loading = undefined; });

    return this.loading;
  }

  private async refresh(): Promise<LLMInfo[]> {
    try {
      // The router's public catalog includes per-provider availability and tool support.
      const response = await fetch(HF_ROUTER_URL + '/models', { redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (!response.ok) {
        await response.body?.cancel();
        throw createAIExecutionFailure('provider_unavailable');
      }

      const models = parseHuggingFaceCatalog(await response.json());
      this.cached = { models, until: Date.now() + 300_000 };

      return models;
    } catch {
      if (!this.cached) throw createAIExecutionFailure('provider_unavailable');

      this.cached.until = Date.now() + 30_000;

      return this.cached.models;
    }
  }
}
