import { z } from 'zod';
import type { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';
import {
  AIExecutionFailure,
  createAIExecutionFailure,
} from '../../../../../domain/errors/AIExecutionFailure.js';

const catalog = z.object({ data: z.array(z.unknown()) });
const entry = z.object({
  id: z.string().regex(/^[\w][\w.-]*\/[\w][\w.-]*$/),
  context_window: z.number().int().positive().optional().catch(undefined),
});

// Agent discovery currently omits windows. Use the smaller local estimate only for
// IDs with >=200K in Perplexity's Orchestrator table or upstream specifications.
// A window estimate never grants tools or changes advertised provider metadata.
type Capability = 'both' | 'search' | 'functions';
const estimatedWindow = 128_000;
const routes = new Map<string, { capability?: Capability; estimatedWindow?: number }>([
  ['anthropic/claude-fable-5', { capability: 'both', estimatedWindow }],
  ['anthropic/claude-fable-5-1', { capability: 'both', estimatedWindow }],
  ['anthropic/claude-fable-5-2', { capability: 'both', estimatedWindow }],
  ['anthropic/claude-haiku-4-5', { capability: 'both', estimatedWindow }],
  ['anthropic/claude-haiku-5-5', { capability: 'both', estimatedWindow }],
  ['anthropic/claude-opus-4-5', { capability: 'both', estimatedWindow }],
  ['anthropic/claude-opus-4-6', { capability: 'both', estimatedWindow }],
  ['anthropic/claude-opus-4-7', { capability: 'both', estimatedWindow }],
  ['anthropic/claude-opus-4-8', { capability: 'both', estimatedWindow }],
  ['anthropic/claude-opus-5', { capability: 'both', estimatedWindow }],
  ['anthropic/claude-opus-5-5', { capability: 'both', estimatedWindow }],
  ['anthropic/claude-sonnet-4-5', { capability: 'both', estimatedWindow }],
  ['anthropic/claude-sonnet-4-6', { capability: 'both', estimatedWindow }],
  ['anthropic/claude-sonnet-5', { capability: 'both', estimatedWindow }],
  ['anthropic/claude-sonnet-5-5', { capability: 'both', estimatedWindow }],
  ['google/gemini-3-flash-preview', { capability: 'both', estimatedWindow }],
  ['google/gemini-3.1-flash-lite', { capability: 'both', estimatedWindow }],
  ['google/gemini-3.1-pro-preview', { capability: 'both', estimatedWindow }],
  ['google/gemini-3.5-flash', { capability: 'both', estimatedWindow }],
  ['google/gemini-3.5-flash-lite', { capability: 'both', estimatedWindow }],
  ['google/gemini-3.6-flash', { capability: 'both', estimatedWindow }],
  ['google/gemini-3.7-flash', { capability: 'both', estimatedWindow }],
  ['google/gemini-3.8-flash', { capability: 'both', estimatedWindow }],
  ['google/gemini-4-argon', { capability: 'both', estimatedWindow }],
  ['google/gemini-4-carbon', { capability: 'both', estimatedWindow }],
  ['google/gemini-4-hydrogen', { capability: 'both', estimatedWindow }],
  ['google/gemini-4-neon', { capability: 'both', estimatedWindow }],
  ['openai/gpt-5', { capability: 'both', estimatedWindow }],
  ['openai/gpt-5-mini', { capability: 'both', estimatedWindow }],
  ['openai/gpt-5-nano', { capability: 'both', estimatedWindow }],
  ['openai/gpt-5.1', { capability: 'both', estimatedWindow }],
  ['openai/gpt-5.2', { capability: 'both', estimatedWindow }],
  ['openai/gpt-5.3-codex', { capability: 'both', estimatedWindow }],
  ['openai/gpt-5.4', { capability: 'both', estimatedWindow }],
  ['openai/gpt-5.4-mini', { capability: 'both', estimatedWindow }],
  ['openai/gpt-5.4-nano', { capability: 'both', estimatedWindow }],
  ['openai/gpt-5.5', { capability: 'both', estimatedWindow }],
  ['openai/gpt-5.6-luna', { capability: 'both', estimatedWindow }],
  ['openai/gpt-5.6-sol', { capability: 'both', estimatedWindow }],
  ['openai/gpt-5.6-terra', { capability: 'both', estimatedWindow }],
  ['openai/gpt-6-astra', { capability: 'both', estimatedWindow }],
  ['openai/gpt-6-luna', { capability: 'both', estimatedWindow }],
  ['openai/gpt-6-sol', { capability: 'both', estimatedWindow }],
  ['openai/gpt-6.1-sol', { capability: 'both', estimatedWindow }],
  ['openai/gpt-6.1-terra', { capability: 'both', estimatedWindow }],
  ['openai/gpt-6.2-astra', { capability: 'both', estimatedWindow }],
  ['openai/gpt-6.2-sol', { capability: 'both', estimatedWindow }],
  ['openai/gpt-6.3-astra', { estimatedWindow }],
  ['perplexity/deepseek-v4-pro-0813', { capability: 'both', estimatedWindow }],
  ['perplexity/glm-5.3', { capability: 'functions', estimatedWindow }],
  ['perplexity/glm-5.3-flash', { capability: 'both', estimatedWindow }],
  ['perplexity/kimi-k3', { capability: 'both', estimatedWindow }],
  ['perplexity/nemotron-3.5-super-120b-a12b', { capability: 'both' }],
  ['perplexity/sonar', { capability: 'both' }],
  ['xai/grok-4.20-multi-agent', { capability: 'both', estimatedWindow }],
  ['xai/grok-4.20-non-reasoning', { capability: 'both', estimatedWindow }],
  ['xai/grok-4.20-reasoning', { capability: 'both', estimatedWindow }],
  ['xai/grok-4.3', { capability: 'both', estimatedWindow }],
  ['xai/grok-4.5', { capability: 'both', estimatedWindow }],
  ['xai/grok-4.6', { capability: 'both', estimatedWindow }],
  ['xai/grok-4.7', { capability: 'both', estimatedWindow }],
]);

export function estimatePerplexityWindow(model: string): number | undefined {
  const prefix = 'perplexity/';

  return model.startsWith(prefix) ? routes.get(model.slice(prefix.length))?.estimatedWindow : undefined;
}

export function parsePerplexityModels(payload: unknown): LLMInfo[] {
  const models = new Map<string, LLMInfo>();

  for (const row of catalog.parse(payload).data) {
    const model = entry.safeParse(row);
    if (!model.success) {
      continue;
    }

    const providerModel = model.data.id;
    const id = 'perplexity/' + providerModel;
    const capability = routes.get(providerModel)?.capability;

    models.set(id, {
      id,
      providerModel,
      displayName: providerModel,
      provider: 'Perplexity',
      ...(model.data.context_window && { maxContextLength: model.data.context_window }),
      type: 'llm',
      supportsInstructions: true,
      supportsTools: capability === 'both' || capability === 'functions',
      supportedHostedTools: capability === 'both' || capability === 'search' ? ['perplexity_web_search'] : [],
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
