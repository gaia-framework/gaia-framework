import { z } from 'zod';
import { createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import type { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';
import type { ReasoningEffort } from '../../../../../domain/models/llms/LLMSettings.js';

export const ABLITERATION_API_URL = 'https://api.abliteration.ai/v1';

// The upstream catalog omits deprecation and per-model Responses effort metadata.
const reasoningEfforts = new Map<string, readonly ReasoningEffort[]>([
  ['arlen-1', ['none', 'low', 'high', 'max']],
  ['abliterated-model', ['none', 'minimal', 'low', 'medium', 'high', 'xhigh']],
  ['abliterated-model-large-v2', ['low', 'high', 'max']],
  ['abliterated-model-large-flash', ['none', 'low', 'high', 'max']],
]);

const catalogSchema = z.object({ data: z.array(z.unknown()) });
const modelSchema = z.object({
  id: z.string(),
  display_name: z.string().min(1),
  access: z.object({ available: z.boolean(), locked: z.boolean() }),
  is_ready: z.boolean(),
  input_modalities: z.array(z.string()),
  output_modalities: z.array(z.string()),
  supported_features: z.array(z.string()),
  context_length: z.number().int().positive().nullish(),
  max_output_length: z.number().int().positive().nullish(),
});

function toModelInfo(item: unknown): LLMInfo | undefined {
  const result = modelSchema.safeParse(item);
  if (!result.success) return;

  const model = result.data;
  const efforts = reasoningEfforts.get(model.id);
  if (!efforts || !model.is_ready || !model.access.available || model.access.locked) return;
  if (!model.input_modalities.includes('text') || !model.output_modalities.includes('text')) return;

  const supportsReasoning = model.supported_features.includes('reasoning');
  return {
    id: 'abliteration/' + model.id,
    providerModel: model.id,
    provider: 'Abliteration AI',
    displayName: model.display_name,
    type: 'llm',
    supportsInstructions: true,
    supportsTools: model.supported_features.includes('tools'),
    supportsReasoning,
    supportedReasoningEfforts: supportsReasoning ? efforts : undefined,
    inputModalities: model.input_modalities.includes('image') ? ['text', 'image'] : ['text'],
    outputModalities: ['text'],
    maxContextLength: model.context_length ?? undefined,
    maxOutputTokens: model.max_output_length ?? undefined,
  };
}

export class AbliterationCatalog {
  private cache?: { models: LLMInfo[]; expiresAt: number };
  private pending?: Promise<LLMInfo[]>;

  constructor(private readonly baseURL: string, private readonly apiKey: string) {}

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
      const model = toModelInfo(item);
      if (model) models.set(model.id, model);
    }

    const available = [...models.values()];
    this.cache = { models: available, expiresAt: Date.now() + 300_000 };
    return available;
  }
}
