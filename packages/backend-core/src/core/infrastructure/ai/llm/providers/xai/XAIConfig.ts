import type { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";

function model(providerModel: string, displayName: string, profile: Partial<LLMInfo> = {}): LLMInfo {
  return {
    id: 'xai/' + providerModel,
    providerModel,
    displayName,
    provider: 'xAI',
    type: 'llm',
    defaultSettings: { temperature: 0.5 },
    ...profile,
  };
}

export const xaiModelInfo: LLMInfo[] = [
  model('grok-beta', 'Grok Beta (xAI)', { maxContextLength: 131_072 }),
  model('grok-2-1212', 'Grok 2 (xAI)', { maxContextLength: 131_072 }),
  model('grok-2-vision-1212', 'Grok 2 Vision (xAI)', { maxContextLength: 32_768 }),
  model('grok-3-beta', 'Grok 3 Beta (xAI)', { maxContextLength: 131_072 }),
  model('grok-3-mini-beta', 'Grok 3 Mini Beta (xAI)', { maxContextLength: 131_072 }),
  model('grok-3-fast-beta', 'Grok 3 Fast Beta (xAI)', { maxContextLength: 131_072 }),
  model('grok-3-mini-fast-beta', 'Grok 3 Mini Fast Beta (xAI)', { maxContextLength: 131_072 }),
  model('grok-4-0709', 'Grok 4 (xAI)', { maxContextLength: 256_000 }),
  model('grok-4-1-fast-reasoning', 'Grok 4.1 Fast Reasoning (xAI)', { maxContextLength: 200_000 }),
  model('grok-4-1-fast-non-reasoning', 'Grok 4.1 Fast Non-Reasoning (xAI)', { maxContextLength: 200_000 }),
  model('grok-4.20-0309-reasoning', 'Grok 4.20 Reasoning (xAI)', { maxContextLength: 200_000 }),
  model('grok-4.20-0309-non-reasoning', 'Grok 4.20 Non-Reasoning (xAI)', { maxContextLength: 200_000 }),
  model('grok-4.20-multi-agent-0309', 'Grok 4.20 Multi-Agent (xAI)', { maxContextLength: 200_000 }),
  model('grok-4.3', 'Grok 4.3 (xAI)', {
    maxContextLength: 1_000_000,
    supportsTools: true,
    defaultSettings: { maxTokens: 10_000, temperature: 0.5 },
  }),
];
