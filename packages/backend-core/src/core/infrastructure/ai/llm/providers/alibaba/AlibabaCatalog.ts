import type { LLMInfo } from '../../../../../domain/models/llms/LLMInfo.js';
import { z } from 'zod';

// /models includes speech, translation and image IDs as well as models without a Responses route.
const supported = new Set([
  'qwen4-max', 'qwen4-35b-a3b', 'qwen3.8-max', 'qwen3.8-flash', 'qwen3.8-27b', 'qwen3.8-2.4t-a95b',
  'qwen3.7-max', 'qwen3.7-plus', 'qwen3.7-flash', 'qwen3.6-plus', 'qwen3.6-flash', 'qwen3.5-flash',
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
        // Conservative local compaction budget below the workspace Responses input ceiling.
        maxContextLength: 128_000,
      }));
      this.refreshAfter = Date.now() + 300_000;
    } catch {
      this.refreshAfter = Date.now() + 30_000;
    }
  }
}
