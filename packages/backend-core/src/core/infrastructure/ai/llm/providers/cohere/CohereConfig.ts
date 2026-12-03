import type { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";

export const cohereModelInfo: LLMInfo[] = [
  {
    id: 'cohere/command-a-plus-05-2026',
    providerModel: 'command-a-plus-05-2026',
    displayName: 'Command A+ (Cohere)',
    provider: 'Cohere',
    type: 'llm',
    supportsTools: true,
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    maxContextLength: 128_000,
    maxOutputTokens: 64_000,
    defaultSettings: { maxTokens: 2048 },
  }
];
