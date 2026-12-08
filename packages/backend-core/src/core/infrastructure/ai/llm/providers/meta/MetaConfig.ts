import type { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';
import type { LLMSettings } from '../../../../../domain/models/llms/LLMSettings.js';
import { AIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import type { Responses } from 'openai/resources/responses/responses.js';

export const META_BASE_URL = 'https://api.meta.ai/v1';
export const metaModelInfo: LLMInfo[] = [
  textModel('muse-spark-1.3', 'Muse Spark 1.3'),
  textModel('muse-wonder-1.0', 'Muse Wonder 1.0'),
  textModel('muse-ember-1.1', 'Muse Ember 1.1', 524_288),
  textModel('muse-ember-1.0', 'Muse Ember 1.0', 524_288),
];

function textModel(
  providerModel: string,
  displayName: string,
  maxOutputTokens?: number,
): LLMInfo {
  return {
    id: `meta/${providerModel}`,
    providerModel,
    displayName,
    provider: 'Meta',
    type: 'llm',
    supportsTools: true,
    supportsInstructions: true,
    supportsReasoning: true,
    supportedReasoningEfforts: [
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ],
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    maxContextLength: 1_048_576,
    ...(maxOutputTokens !== undefined && { maxOutputTokens }),
  };
}

export function metaRejection(message: string): AIExecutionFailure {
  return new AIExecutionFailure({
    code: 'provider_request_rejected',
    category: 'request_rejected',
    statusCode: 422,
    retryable: false,
    message,
  });
}

export function validateMetaSettings(
  model: string,
  settings?: LLMSettings | null,
): LLMInfo {
  const info = metaModelInfo.find((item) => item.id === model);

  if (!info) throw metaRejection('Unknown Meta LLM model.');

  if (
    settings?.reasoningEffort &&
    !info.supportedReasoningEfforts?.includes(settings.reasoningEffort)
  ) {
    throw metaRejection(
      'The selected Muse model supports minimal, low, medium, high, xhigh, and max reasoning; none is unsupported.',
    );
  }

  for (const [value, minimum, maximum] of [
    [settings?.temperature, 0, 2],
    [settings?.topP, 0, 1],
    [settings?.frequencyPenalty, -2, 2],
    [settings?.presencePenalty, -2, 2],
  ] as const) {
    if (
      value !== undefined &&
      (!Number.isFinite(value) || value < minimum || value > maximum)
    ) {
      throw metaRejection('Invalid Meta sampling setting.');
    }
  }

  const outputCeiling = info.maxOutputTokens ?? info.maxContextLength! - 1;

  if (
    settings?.maxTokens !== undefined &&
    (!Number.isSafeInteger(settings.maxTokens) ||
      settings.maxTokens < 16 ||
      settings.maxTokens > outputCeiling)
  ) {
    throw metaRejection(
      'Meta output-token limit must be an integer of at least 16 and fit within the model output limit.',
    );
  }

  return info;
}

/** Applied to every initial request, tool turn, and approval continuation. */
export function metaResponsesPolicy(
  request: Responses.ResponseCreateParamsNonStreaming,
  settings?: LLMSettings | null,
): Responses.ResponseCreateParamsNonStreaming {
  validateMetaSettings('meta/' + request.model, settings);

  for (const tool of request.tools ?? []) {
    if (
      tool.type !== 'function' ||
      !/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)?$/.test(tool.name)
    ) {
      throw metaRejection(
        'Meta supports GAIA function tools with at most one dot in the name, not OpenAI-hosted tools.',
      );
    }
    if (tool.parameters?.type !== 'object')
      throw metaRejection('Meta function parameters must be an object schema.');
  }

  return {
    model: request.model,
    input: request.input,
    instructions: request.instructions,
    tools: request.tools?.map((tool) => ({ ...tool, strict: false })),
    parallel_tool_calls: request.parallel_tool_calls,
    text: request.text,
    max_output_tokens: request.max_output_tokens,
    store: false,
    include: ['reasoning.encrypted_content'],
    tool_choice: 'auto',
    reasoning: {
      summary: 'detailed',
      ...(settings?.reasoningEffort && { effort: settings.reasoningEffort }),
    },
    ...(settings?.temperature !== undefined && {
      temperature: settings.temperature,
    }),
    ...(settings?.topP !== undefined && { top_p: settings.topP }),
    ...(settings?.frequencyPenalty !== undefined && {
      frequency_penalty: settings.frequencyPenalty,
    }),
    ...(settings?.presencePenalty !== undefined && {
      presence_penalty: settings.presencePenalty,
    }),
  };
}
