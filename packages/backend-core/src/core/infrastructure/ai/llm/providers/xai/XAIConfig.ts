import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";

export const xaiModelInfo: LLMInfo[] = [
  {
    id: "xai/grok-beta",
    providerModel: "grok-beta",
    maxContextLength: 131_072,
    displayName: "Grok Beta (xAI)",
    provider: "xAI",
    type: "llm",
    defaultSettings: { maxTokens: 2000, temperature: 0.5 },
  },
  {
    id: "xai/grok-2-1212",
    providerModel: "grok-2-1212",
    maxContextLength: 131_072,
    displayName: "Grok 2 (xAI)",
    provider: "xAI",
    type: "llm",
    defaultSettings: { maxTokens: 2000, temperature: 0.5 }
  },
  {
    id: "xai/grok-2-vision-1212",
    providerModel: "grok-2-vision-1212",
    maxContextLength: 32_768,
    displayName: "Grok 2 Vision (xAI)",
    provider: "xAI",
    type: "llm",
    defaultSettings: { maxTokens: 2000, temperature: 0.5 }
  },
  {
    id: "xai/grok-3-beta",
    providerModel: "grok-3-beta",
    displayName: "Grok 3 Beta (xAI)",
    provider: "xAI",
    type: "llm",
    maxContextLength: 131072,
    defaultSettings: { maxTokens: 2000, temperature: 0.5 }
  },
  {
    id: 'xai/grok-3-mini-beta',
    providerModel: 'grok-3-mini-beta',
    displayName: 'Grok 3 Mini Beta (xAI)',
    provider: 'xAI',
    type: 'llm',
    maxContextLength: 131072,
    defaultSettings: { maxTokens: 2000, temperature: 0.5 }
  },
  {
    id: 'xai/grok-3-fast-beta',
    providerModel: 'grok-3-fast-beta',
    displayName: 'Grok 3 Fast Beta (xAI)',
    provider: 'xAI',
    type: 'llm',
    maxContextLength: 131072,
    defaultSettings: { maxTokens: 2000, temperature: 0.5 }
  },
  {
    id: 'xai/grok-3-mini-fast-beta',
    providerModel: 'grok-3-mini-fast-beta',
    displayName: 'Grok 3 Mini Fast Beta (xAI)',
    provider: 'xAI',
    type: 'llm',
    maxContextLength: 131072,
    defaultSettings: { maxTokens: 2000, temperature: 0.5 }
  },
  {
    id: 'xai/grok-4-0709',
    providerModel: 'grok-4-0709',
    displayName: 'Grok 4 (xAI)',
    provider: 'xAI',
    type: 'llm',
    maxContextLength: 256000,
    defaultSettings: { maxTokens: 5000, temperature: 0.5 }
  },
  {
    id: 'xai/grok-4-1-fast-reasoning',
    providerModel: 'grok-4-1-fast-reasoning',
    displayName: 'Grok 4.1 Fast Reasoning (xAI)',
    provider: 'xAI',
    type: 'llm',
    maxContextLength: 200000,
    defaultSettings: { maxTokens: 5000, temperature: 0.5 }
  },
  {
    id: 'xai/grok-4-1-fast-non-reasoning',
    providerModel: 'grok-4-1-fast-non-reasoning',
    displayName: 'Grok 4.1 Fast Non-Reasoning (xAI)',
    provider: 'xAI',
    type: 'llm',
    maxContextLength: 200000,
    defaultSettings: { maxTokens: 5000, temperature: 0.5 }
  },
  {
    id: 'xai/grok-4.20-0309-reasoning',
    providerModel: 'grok-4.20-0309-reasoning',
    displayName: 'Grok 4.20 Reasoning (xAI)',
    provider: 'xAI',
    type: 'llm',
    maxContextLength: 200000,
    defaultSettings: { maxTokens: 5000, temperature: 0.5 }
  },
  {
    id: 'xai/grok-4.20-0309-non-reasoning',
    providerModel: 'grok-4.20-0309-non-reasoning',
    displayName: 'Grok 4.20 Non-Reasoning (xAI)',
    provider: 'xAI',
    type: 'llm',
     maxContextLength: 200000,
     defaultSettings: { maxTokens: 5000, temperature: 0.5 }
  },
  {
    id: 'xai/grok-4.20-multi-agent-0309',
    providerModel: 'grok-4.20-multi-agent-0309',
    displayName: 'Grok 4.20 Multi-Agent (xAI)',
    provider: 'xAI',
    type: 'llm',
     maxContextLength: 200000,
     defaultSettings: { maxTokens: 5000, temperature: 0.5 }
  },
  {
    id: 'xai/grok-4.3',
    providerModel: 'grok-4.3',
    displayName: 'Grok 4.3 (xAI)',
    provider: 'xAI',
    type: 'llm',
    maxContextLength: 1000000,
    supportsTools: true,
    defaultSettings: { maxTokens: 10000, temperature: 0.5 }
  }
];