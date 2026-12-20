import type { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';
import { z } from 'zod';

// Model Studio lists IDs for every modality, without the output limits from its model cards.
// Qwen4 accepts 262,144 only in thinking mode. Default to the maximum shared by both modes.
const qwen4 = { maxOutputTokens: 262_144, defaultSettings: { maxTokens: 131_072 } };
const supported = new Map<string, Pick<LLMInfo, 'maxOutputTokens' | 'defaultSettings'>>([
  ['qwen4-max', qwen4],
  ['qwen4-35b-a3b', qwen4],
  ['qwen3.8-max', { maxOutputTokens: 131_072 }],
  ['qwen3.8-flash', { maxOutputTokens: 131_072 }],
  ['qwen3.8-27b', { maxOutputTokens: 131_072 }],
  ['qwen3.8-2.4t-a95b', { maxOutputTokens: 131_072 }],
  ['qwen3.7-max', { maxOutputTokens: 131_072 }],
  ['qwen3.7-plus', { maxOutputTokens: 131_072 }],
  ['qwen3.7-flash', { maxOutputTokens: 131_072 }],
  ['qwen3.6-plus', { maxOutputTokens: 65_536 }],
  ['qwen3.6-flash', { maxOutputTokens: 65_536 }],
  ['qwen3.5-flash', { maxOutputTokens: 65_536 }],
]);
const responseSchema = z.object({ data: z.array(z.object({ id: z.string() })) });

export class AlibabaCatalog {
  private models: LLMInfo[] = [];
  private refreshAfter = 0;
  private loading?: Promise<void>;

  async list(workspace: { baseURL: string; apiKey: string }): Promise<LLMInfo[]> {
    if (Date.now() >= this.refreshAfter) {
      this.loading ??= this.refresh(workspace).finally(() => { this.loading = undefined; });
      await this.loading;
    }

    return this.models;
  }

  private async refresh({ baseURL, apiKey }: { baseURL: string; apiKey: string }) {
    try {
      const response = await fetch(baseURL + '/models', { headers: { Authorization: 'Bearer ' + apiKey },
        redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) this.models = [];

        await response.body?.cancel();
        throw new Error('Alibaba model discovery failed');
      }

      const { data } = responseSchema.parse(await response.json());
      this.models = data.filter(row => supported.has(row.id)).map(({ id }) => ({
        id: 'alibaba/' + id, providerModel: id, displayName: id.replace('qwen', 'Qwen ').replaceAll('-', ' '), provider: 'Alibaba Cloud', type: 'llm',
        supportsTools: true, supportsInstructions: true,
        ...(id === 'qwen4-max' && {
          supportsReasoning: true,
          supportedReasoningEfforts: ['none', 'low', 'high', 'xhigh'] as LLMInfo['supportedReasoningEfforts']
        }),
        ...(id.startsWith('qwen3.8-') && {
          supportsReasoning: true,
          supportedReasoningEfforts: ['none', 'low', 'medium', 'xhigh'] as LLMInfo['supportedReasoningEfforts']
        }),
        inputModalities: ['text'], outputModalities: ['text'],
        maxContextLength: 1_000_000,
        maxInputTokens: 983_616,
        ...supported.get(id),
      }));
      this.refreshAfter = Date.now() + 300_000;
    } catch {
      this.refreshAfter = Date.now() + 30_000;
    }
  }
}
