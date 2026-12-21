import { z } from 'zod';
import type { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';
import { createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';

// The models endpoint also lists legacy M2 IDs which have no Responses endpoint.
const profiles = new Map([
  ['MiniMax-M4', 256_000],
  ['MiniMax-M3.1-Flash', 512_000],
  ['MiniMax-M3', 512_000],
]);
const listing = z.object({ data: z.array(z.object({ id: z.string() })) });

export function miniMaxProfile(providerModel: string): LLMInfo | undefined {
  const maxOutputTokens = profiles.get(providerModel);
  if (!maxOutputTokens) return undefined;

  return {
    id: 'minimax/' + providerModel,
    providerModel,
    displayName: providerModel,
    provider: 'MiniMax',
    type: 'llm',
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    maxContextLength: 1_000_000,
    maxOutputTokens,
    supportsTools: true,
    supportsInstructions: true,
    supportsReasoning: true,
    // M3 accepts all non-none efforts as "on". M4 and Flash let the caller set the depth.
    supportedReasoningEfforts: providerModel === 'MiniMax-M3'
      ? ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
      : ['low', 'medium', 'high', 'xhigh', 'max'],
  };
}

export class MiniMaxCatalog {
  private cached?: { models: LLMInfo[]; expires: number };
  private loading?: Promise<LLMInfo[]>;

  constructor(private readonly baseURL: string, private readonly apiKey: string) {}

  async list(): Promise<LLMInfo[]> {
    if (this.cached && this.cached.expires > Date.now()) return this.cached.models;

    this.loading ??= this.load().finally(() => {
      this.loading = undefined;
    });

    return this.loading;
  }

  private async load(): Promise<LLMInfo[]> {
    const response = await fetch(this.baseURL + '/models', {
      headers: { Authorization: 'Bearer ' + this.apiKey, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      await response.body?.cancel();

      if (response.status === 401) throw createAIExecutionFailure('provider_authentication_failed');
      if (response.status === 403) throw createAIExecutionFailure('provider_access_denied');
      throw createAIExecutionFailure('provider_unavailable');
    }

    const { data } = listing.parse(await response.json());
    const available = new Set(data.map(row => row.id));
    const models = [...profiles.keys()].filter(id => available.has(id)).map(id => miniMaxProfile(id)!);
    this.cached = { models, expires: Date.now() + 300_000 };

    return models;
  }
}
