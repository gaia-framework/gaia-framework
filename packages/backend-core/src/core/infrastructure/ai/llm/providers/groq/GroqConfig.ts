import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";

export const groqModelInfo: LLMInfo[] = [
  {
    id: 'groq/llama3-8b-8192',
    providerModel: 'llama3-8b-8192',
    maxContextLength: 8_192,
    displayName: 'Llama3 8B (Groq)',
    provider: 'Groq',
    type: 'llm',
    defaultSettings: { maxTokens: 500, temperature: 0.7 }
  },
  {
    id: 'groq/llama3-70b-8192',
    providerModel: 'llama3-70b-8192',
    maxContextLength: 8_192,
    displayName: 'Llama3 70B (Groq)',
    provider: 'Groq',
    type: 'llm',
    defaultSettings: { maxTokens: 500, temperature: 0.7 }
  },
  {
    id: 'groq/mixtral-8x7b-32768',
    providerModel: 'mixtral-8x7b-32768',
    maxContextLength: 32_768,
    displayName: 'Mixtral 8x7B (Groq)',
    provider: 'Groq',
    type: 'llm',
    defaultSettings: { maxTokens: 500, temperature: 0.7 }
  },
  {
    id: 'groq/gemma-7b-it',
    providerModel: 'gemma-7b-it',
    maxContextLength: 8_192,
    displayName: 'Gemma 7B (Groq)',
    provider: 'Groq',
    type: 'llm',
    defaultSettings: { maxTokens: 500, temperature: 0.7 }
  },
  {
    id: 'groq/gemma2-9b-it',
    providerModel: 'gemma2-9b-it',
    maxContextLength: 8_192,
    displayName: 'Gemma2 9B (Groq)',
    provider: 'Groq',
    type: 'llm',
    defaultSettings: { maxTokens: 500, temperature: 0.7 }
  },
  {
    id: 'groq/llama3-groq-70b-8192-tool-use-preview',
    providerModel: 'llama3-groq-70b-8192-tool-use-preview',
    maxContextLength: 8_192,
    displayName: 'Llama3 Groq 70B (Preview)',
    provider: 'Groq',
    type: 'llm',
    defaultSettings: { maxTokens: 500, temperature: 0.7 }
  },
  {
    id: 'groq/llama3-groq-8b-8192-tool-use-preview',
    providerModel: 'llama3-groq-8b-8192-tool-use-preview',
    maxContextLength: 8_192,
    displayName: 'Llama3 Groq 8B (Preview)',
    provider: 'Groq',
    type: 'llm',
    defaultSettings: { maxTokens: 500, temperature: 0.7 }
  },
  {
    id: 'groq/llama-3.1-405b-reasoning',
    providerModel: 'llama-3.1-405b-reasoning',
    displayName: 'Llama 3.1 405B (Reasoning)',
    provider: 'Groq',
    type: 'llm',
    defaultSettings: { maxTokens: 500, temperature: 0.7 }
  },
  {
    id: 'groq/llama-3.3-70b-versatile',
    providerModel: 'llama-3.3-70b-versatile',
    displayName: 'Llama 3.3 70B (Versatile)',
    provider: 'Groq',
    type: 'llm',
    maxContextLength: 131072,
    defaultSettings: { maxTokens: 500, temperature: 0.7 }
  },
  {
    id: 'groq/llama-3.1-8b-instant',
    providerModel: 'llama-3.1-8b-instant',
    displayName: 'Llama 3.1 8B (Instant)',
    provider: 'Groq',
    type: 'llm',
    maxContextLength: 131072,
    defaultSettings: { maxTokens: 500, temperature: 0.7 }
  },
  {
    id: 'groq/llava-v1.5-7b-4096-preview',
    providerModel: 'llava-v1.5-7b-4096-preview',
    maxContextLength: 4_096,
    supportsTools: false,
    displayName: 'Llava v1.5 7B (Preview)',
    provider: 'Groq',
    type: 'llm',
    defaultSettings: { maxTokens: 500, temperature: 0.7 }
  },
  {
    id: 'groq/llama-3.2-1b-preview',
    providerModel: 'llama-3.2-1b-preview',
    maxContextLength: 128_000,
    displayName: 'Llama 3.2 1B (Preview)',
    provider: 'Groq',
    type: 'llm',
    defaultSettings: { maxTokens: 500, temperature: 0.7 }
  },
  {
    id: 'groq/llama-3.2-3b-preview',
    providerModel: 'llama-3.2-3b-preview',
    maxContextLength: 128_000,
    displayName: 'Llama 3.2 3B (Preview)',
    provider: 'Groq',
    type: 'llm',
    defaultSettings: { maxTokens: 500, temperature: 0.7 }
  },
  {
    id: 'groq/llama-3.2-11b-vision-preview',
    providerModel: 'llama-3.2-11b-vision-preview',
    displayName: 'Llama 3.2 11B (Vision Preview)',
    provider: 'Groq',
    type: 'llm',
    defaultSettings: { maxTokens: 500, temperature: 0.7 }
  },
  {
    id: 'groq/llama-3.2-90b-vision-preview',
    providerModel: 'llama-3.2-90b-vision-preview',
    displayName: 'Llama 3.2 90B (Vision Preview)',
    provider: 'Groq',
    type: 'llm',
    defaultSettings: { maxTokens: 500, temperature: 0.7 }
  },
  {
    id: `groq/deepseek-r1-distill-llama-70b`,
    providerModel: `deepseek-r1-distill-llama-70b`,
    maxContextLength: 128_000,
    displayName: `DeepSeek R1 Distill Llama 70B`,
    provider: `Groq`,
    type: 'llm',
    defaultSettings: { maxTokens: 5000, temperature: 0.7 }
  },
  {
    id: 'groq/meta-llama/llama-4-scout-17b-16e-instruct',
    providerModel: 'llama-4-scout-17b-16e-instruct',
    displayName: 'Llama 4 Scout 17B (Instruct)',
    provider: 'Groq',
    type: 'llm',
    maxContextLength: 131072,
    maxOutputTokens: 8192,
    defaultSettings: { maxTokens: 5000, temperature: 0.7 }
  },
  {
    id: 'groq/meta-llama/llama-4-maverick-17b-128e-instruct',
    providerModel: 'llama-4-maverick-17b-128e-instruct',
    displayName: 'Llama 4 Maverick 17B (Instruct)',
    provider: 'Groq',
    type: 'llm',
    maxContextLength: 131072,
    maxOutputTokens: 8192,
    defaultSettings: { maxTokens: 5000, temperature: 0.7 }
  },
  {
    id: 'groq/moonshotai/kimi-k2-instruct',
    providerModel: 'kimi-k2-instruct',
    displayName: 'Kimi K2 Instruct (Groq)',
    provider: 'Groq',
    type: 'llm',
    maxContextLength: 131072,
    maxOutputTokens: 16384,
    defaultSettings: { maxTokens: 5000, temperature: 0.7 }
  },
  {
    id: 'groq/openai/gpt-oss-120b',
    providerModel: 'openai/gpt-oss-120b',
    displayName: 'GPT OSS 120B (Groq)',
    provider: 'Groq',
    type: 'llm',
    maxContextLength: 131072,
    maxOutputTokens: 32766,
    defaultSettings: { maxTokens: 5000, temperature: 0.7 }
  },
  {
    id: 'groq/openai/gpt-oss-20b',
    providerModel: 'openai/gpt-oss-20b',
    displayName: 'GPT OSS 20B (Groq)',
    provider: 'Groq',
    type: 'llm',
    maxContextLength: 131072,
    maxOutputTokens: 32766,
    defaultSettings: { maxTokens: 5000, temperature: 0.7 }
  }
];