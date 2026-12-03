import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";

export const deepSeekModelInfo: LLMInfo[] = [
  {
    id: `deepseek/deepseek-chat`,
    providerModel: `deepseek-chat`,
    displayName: `DeepSeek Chat`,
    provider: `DeepSeek`,
    type: 'llm',
    defaultSettings: {
      maxTokens: 100,
      temperature: 0.5
    }
  },
  {
    id: `deepseek/deepseek-coder`,
    providerModel: `deepseek-coder`,
    displayName: `DeepSeek Code`,
    provider: `DeepSeek`,
    type: 'llm',
    defaultSettings: {
      maxTokens: 100,
      temperature: 0.5
    }
  }
];