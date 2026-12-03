import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";

export const openRouterModelInfo: LLMInfo[] = [
  {
    id: 'openrouter/free',
    providerModel: 'openrouter/free',
    maxContextLength: 200000,
    displayName: 'OpenRouter Free',
    provider: 'OpenRouter',
    type: 'llm',
  },
  {
    id: 'openrouter/nvidia/nemotron-3.5-lightning:free',
    providerModel: 'nvidia/nemotron-3.5-lightning:free',
    maxContextLength: 1000000,
    maxOutputTokens: 65536,
    displayName: 'Nemotron 3.5 Lightning (free)',
    provider: 'OpenRouter',
    type: 'llm',
  },
];
