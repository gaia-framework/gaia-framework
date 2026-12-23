import { z } from 'zod';
import type { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';
import { AuthenticatedModelCatalog } from '../compatible/AuthenticatedModelCatalog.js';

export const SILK_COMPUTE_API_URL = 'https://api.silkcompute.com';

// /models reports budgets and efforts, but omits modalities. Responses silently drops video.
const visionModels = new Set([
  'deepseek-v4.1-flash-1214-uncensored',
  'glm-5.3-flash-uncensored',
  'glm-5.4-uncensored',
  'hy4-uncensored',
  'kimi-k3.1-pro',
  'kimi-k3.1-pro-uncensored',
  'qwen4-35b-a3b-uncensored',
]);

const modelSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/),
  context_length: z.number().int().positive(),
  max_completion_tokens: z.number().int().positive(),
  reasoning_efforts: z.array(z.string()).default([]),
});
const effort = z.enum(['none', 'low', 'high', 'max']);

export class SilkComputeCatalog extends AuthenticatedModelCatalog {
  protected toModelInfo(item: unknown): LLMInfo | undefined {
    const result = modelSchema.safeParse(item);
    if (!result.success) return;
    const model = result.data;
    const efforts = effort.options.filter(value => model.reasoning_efforts.includes(value));
    return {
      id: 'silkcompute/' + model.id,
      providerModel: model.id,
      provider: 'Silk Compute',
      displayName: model.id,
      type: 'llm',
      supportsInstructions: true,
      supportsTools: true,
      supportsReasoning: efforts.length > 0,
      supportedReasoningEfforts: efforts.length ? efforts : undefined,
      inputModalities: visionModels.has(model.id) ? ['text', 'image'] : ['text'],
      outputModalities: ['text'],
      maxContextLength: model.context_length,
      maxOutputTokens: model.max_completion_tokens,
    };
  }
}
