import { z } from 'zod';
import type { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';
import { createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';

export const REQUESTY_API_URL = 'https://router.requesty.ai/v1';

// Both catalogs label Responses-capable routes as "chat". Keep the exact routes
// verified with /responses until Requesty publishes a protocol capability.
const verifiedRoutes = [
  'alibaba/qwen3.8-flash',
  'anthropic/claude-haiku-5-5',
  'anthropic/claude-opus-5-5',
  'anthropic/claude-sonnet-5-5',
  'azure/gpt-6.2-sol@eastus',
  'bedrock/claude-sonnet-5-5',
  'bedrock/ergo-1.0',
  'bedrock/ergo-1.0@us-east-2',
  'claude-haiku-5-5',
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-sonnet-5-5@eu',
  'deepseek-v4.1-flash',
  'deepseek/deepseek-v4.1-flash',
  'ergo-1.0',
  'ergo-1.0@us',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
  'gemma-4-31b-it',
  'glm-5.4@eu',
  'google/gemini-3.5-flash-lite',
  'google/gemma-4-31b-it',
  'gpt-6-luna',
  'gpt-6.1-terra',
  'gpt-6.2-sol',
  'gpt-6.2-sol@eu',
  'gpt-6.2-sol@us',
  'kimi-k3.1-pro',
  'minimaxi/minimax-m4',
  'mistral-small-2603',
  'mistral/mistral-small-latest',
  'nemotron-3-nano-omni-30b-a3b-reasoning',
  'nemotron-3-ultra-550b-a55b',
  'nemotron-3.5-lightning-30b-a3b',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  'nvidia/nemotron-3-ultra-550b-a55b',
  'nvidia/nemotron-3.5-lightning-30b-a3b',
  'openai/gpt-4.1-mini',
  'openai/gpt-6.1-terra',
  'openai/gpt-6.2-sol',
  'qwen3.8-flash',
  'tensorx/qwen4-35b-a3b',
  'vertex/claude-opus-5-5',
  'vertex/gemini-4-hydrogen@eu',
  'zai/glm-5.4',
];

const catalog = z.object({ data: z.array(z.unknown()) });
const effort = z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const entry = z.object({
  id: z.string().min(1),
  api: z.literal('chat'),
  supports_output_text: z.literal(true),
  supports_tool_calling: z.boolean().optional(),
  supports_vision_inline: z.boolean().optional(),
  supports_reasoning: z.boolean().optional(),
  reasoning: z.object({ supported_efforts: z.array(z.string()).optional() }).nullish(),
  context_window: z.number().int().nonnegative().nullish(),
  max_output_tokens: z.number().int().nonnegative().nullish(),
});

export function parseRequestyCatalog(payloads: unknown[], additionalRoutes: readonly string[]): LLMInfo[] {
  const supported = new Set([...verifiedRoutes, ...additionalRoutes]);
  const models = new Map<string, LLMInfo>();

  for (const payload of payloads) {
    for (const row of catalog.parse(payload).data) {
      const result = entry.safeParse(row);

      if (!result.success || !supported.has(result.data.id)) {
        continue;
      }

      const route = result.data;
      const id = 'requesty/' + route.id;
      const efforts = route.reasoning?.supported_efforts?.flatMap(value => {
        const parsed = effort.safeParse(value);

        return parsed.success ? [parsed.data] : [];
      });

      models.set(id, {
        id,
        type: 'llm',
        provider: 'Requesty',
        providerModel: route.id,
        displayName: route.id,
        supportsTools: route.supports_tool_calling === true,
        supportsInstructions: true,
        supportsReasoning: route.supports_reasoning === true,
        supportedReasoningEfforts: route.supports_reasoning && efforts?.length ? efforts : undefined,
        inputModalities: route.supports_vision_inline ? ['text', 'image'] : ['text'],
        outputModalities: ['text'],
        maxContextLength: route.context_window || undefined,
        maxOutputTokens: route.max_output_tokens || undefined,
      });
    }
  }

  return Array.from(models.values());
}

export class RequestyCatalog {
  private cached?: { until: number; models: LLMInfo[] };
  private loading?: Promise<LLMInfo[]>;

  constructor(
    private readonly baseURL: string,
    private readonly apiKey: string,
    private readonly additionalRoutes: readonly string[],
  ) {}

  async list(): Promise<LLMInfo[]> {
    if (this.cached && this.cached.until > Date.now()) {
      return this.cached.models;
    }

    this.loading ??= this.refresh().finally(() => {
      this.loading = undefined;
    });

    return this.loading;
  }

  private async refresh(): Promise<LLMInfo[]> {
    const payloads = await Promise.all(['models', 'models/managed'].map(async path => {
      const response = await fetch(this.baseURL + '/' + path, {
        headers: { Authorization: 'Bearer ' + this.apiKey },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });

      if (!response.ok) {
        await response.body?.cancel();

        if (response.status === 401) {
          throw createAIExecutionFailure('provider_authentication_failed');
        }

        if (response.status === 403) {
          throw createAIExecutionFailure('provider_access_denied');
        }

        throw createAIExecutionFailure('provider_unavailable');
      }

      return response.json() as Promise<unknown>;
    }));

    const models = parseRequestyCatalog(payloads, this.additionalRoutes);
    this.cached = { until: Date.now() + 300_000, models };

    return models;
  }
}
