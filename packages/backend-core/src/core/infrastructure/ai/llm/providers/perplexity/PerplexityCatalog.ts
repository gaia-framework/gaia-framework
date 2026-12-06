import { z } from 'zod';
import type { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';
import {
  AIExecutionFailure,
  createAIExecutionFailure,
} from '../../../../../domain/errors/AIExecutionFailure.js';

const catalog = z.object({ data: z.array(z.unknown()) });
const entry = z.object({ id: z.string().regex(/^[\w][\w.-]*\/[\w][\w.-]*$/) });

// Discovery returns route IDs only. Enable each capability after a cited search or a function round trip.
type Capability = 'both' | 'search' | 'functions';
const verifiedCapabilities = new Map<string, Capability>([
  ['anthropic/claude-fable-5', 'both'],
  ['anthropic/claude-fable-5-1', 'both'],
  ['anthropic/claude-fable-5-2', 'both'],
  ['anthropic/claude-haiku-4-5', 'both'],
  ['anthropic/claude-haiku-5-5', 'both'],
  ['anthropic/claude-opus-4-5', 'both'],
  ['anthropic/claude-opus-4-6', 'both'],
  ['anthropic/claude-opus-4-7', 'both'],
  ['anthropic/claude-opus-4-8', 'both'],
  ['anthropic/claude-opus-5', 'both'],
  ['anthropic/claude-opus-5-5', 'both'],
  ['anthropic/claude-sonnet-4-5', 'both'],
  ['anthropic/claude-sonnet-4-6', 'both'],
  ['anthropic/claude-sonnet-5', 'both'],
  ['anthropic/claude-sonnet-5-5', 'both'],
  ['google/gemini-3-flash-preview', 'both'],
  ['google/gemini-3.1-flash-lite', 'both'],
  ['google/gemini-3.1-pro-preview', 'both'],
  ['google/gemini-3.5-flash', 'both'],
  ['google/gemini-3.5-flash-lite', 'both'],
  ['google/gemini-3.6-flash', 'both'],
  ['google/gemini-3.7-flash', 'both'],
  ['google/gemini-3.8-flash', 'both'],
  ['google/gemini-4-argon', 'both'],
  ['google/gemini-4-carbon', 'both'],
  ['google/gemini-4-hydrogen', 'both'],
  ['google/gemini-4-neon', 'both'],
  ['openai/gpt-5', 'both'],
  ['openai/gpt-5-mini', 'both'],
  ['openai/gpt-5-nano', 'both'],
  ['openai/gpt-5.1', 'both'],
  ['openai/gpt-5.2', 'both'],
  ['openai/gpt-5.3-codex', 'both'],
  ['openai/gpt-5.4', 'both'],
  ['openai/gpt-5.4-mini', 'both'],
  ['openai/gpt-5.4-nano', 'both'],
  ['openai/gpt-5.5', 'both'],
  ['openai/gpt-5.6-luna', 'both'],
  ['openai/gpt-5.6-sol', 'both'],
  ['openai/gpt-5.6-terra', 'both'],
  ['openai/gpt-6-astra', 'both'],
  ['openai/gpt-6-luna', 'both'],
  ['openai/gpt-6-sol', 'both'],
  ['openai/gpt-6.1-sol', 'both'],
  ['openai/gpt-6.1-terra', 'both'],
  ['openai/gpt-6.2-astra', 'both'],
  ['openai/gpt-6.2-sol', 'both'],
  ['perplexity/deepseek-v4-pro-0813', 'both'],
  ['perplexity/glm-5.3', 'functions'],
  ['perplexity/glm-5.3-flash', 'both'],
  ['perplexity/kimi-k3', 'both'],
  ['perplexity/nemotron-3.5-super-120b-a12b', 'both'],
  ['perplexity/sonar', 'both'],
  ['xai/grok-4.20-multi-agent', 'both'],
  ['xai/grok-4.20-non-reasoning', 'both'],
  ['xai/grok-4.20-reasoning', 'both'],
  ['xai/grok-4.3', 'both'],
  ['xai/grok-4.5', 'both'],
  ['xai/grok-4.6', 'both'],
  ['xai/grok-4.7', 'both'],
]);

export function parsePerplexityModels(payload: unknown): LLMInfo[] {
  const models = new Map<string, LLMInfo>();

  for (const row of catalog.parse(payload).data) {
    const model = entry.safeParse(row);
    if (!model.success) {
      continue;
    }

    const providerModel = model.data.id;
    const id = 'perplexity/' + providerModel;
    const capability = verifiedCapabilities.get(providerModel);

    models.set(id, {
      id,
      providerModel,
      displayName: providerModel,
      provider: 'Perplexity',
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
