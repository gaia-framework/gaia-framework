import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";

export const mistralModelInfo: LLMInfo[] = [
  {
    id: 'mistral/mistral-small-latest',
    providerModel: 'mistral-small-latest',
    maxContextLength: 262144,
    displayName: 'Mistral Small',
    provider: 'Mistral',
    type: 'llm',
    defaultSettings: { maxTokens: 2000, temperature: 0.5 },
  },
  {
    id: 'mistral/mistral-large-latest',
    providerModel: 'mistral-large-latest',
    maxContextLength: 1048576,
    displayName: 'Mistral Large',
    provider: 'Mistral',
    type: 'llm',
    defaultSettings: { maxTokens: 2000, temperature: 0.5 },
  },
  {
    id: 'mistral/ministral-8b-latest',
    providerModel: 'ministral-8b-latest',
    maxContextLength: 262144,
    displayName: 'Ministral 8B',
    provider: 'Mistral',
    type: 'llm',
    defaultSettings: { maxTokens: 2000, temperature: 0.5 },
  },
];
