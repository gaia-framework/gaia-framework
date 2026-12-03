import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";

export const cerebrasModelInfo: LLMInfo[] = [
  {
    id: 'cerebras/qwen-3.8-27b',
    providerModel: 'qwen-3.8-27b',
    maxContextLength: 65536,
    maxOutputTokens: 32768,
    displayName: 'Qwen 3.8 27B',
    provider: 'Cerebras',
    type: 'llm',
  },
  {
    id: 'cerebras/gpt-oss-120b',
    providerModel: 'gpt-oss-120b',
    maxContextLength: 131072,
    maxOutputTokens: 40960,
    displayName: 'GPT-OSS 120B',
    provider: 'Cerebras',
    type: 'llm',
  },
];
