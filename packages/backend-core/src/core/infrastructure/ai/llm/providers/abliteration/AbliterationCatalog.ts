import { z } from 'zod';
import { AuthenticatedModelCatalog } from '../compatible/AuthenticatedModelCatalog.js';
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

export class AbliterationCatalog extends AuthenticatedModelCatalog {
  protected toModelInfo(item: unknown): LLMInfo | undefined {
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
}
