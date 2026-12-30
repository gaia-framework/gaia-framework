import type { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";

function model(providerModel: string, displayName: string, profile: Partial<LLMInfo> = {}): LLMInfo {
  return {
    id: 'groq/' + providerModel,
    providerModel,
    displayName,
    provider: 'Groq',
    type: 'llm',
    defaultSettings: { temperature: 0.7 },
    ...profile,
  };
}

export const groqModelInfo: LLMInfo[] = [
  model('llama3-8b-8192', 'Llama3 8B (Groq)', { maxContextLength: 8_192 }),
  model('llama3-70b-8192', 'Llama3 70B (Groq)', { maxContextLength: 8_192 }),
  model('mixtral-8x7b-32768', 'Mixtral 8x7B (Groq)', { maxContextLength: 32_768 }),
  model('gemma-7b-it', 'Gemma 7B (Groq)', { maxContextLength: 8_192 }),
  model('gemma2-9b-it', 'Gemma2 9B (Groq)', { maxContextLength: 8_192 }),
  model('llama3-groq-70b-8192-tool-use-preview', 'Llama3 Groq 70B (Preview)', { maxContextLength: 8_192 }),
  model('llama3-groq-8b-8192-tool-use-preview', 'Llama3 Groq 8B (Preview)', { maxContextLength: 8_192 }),
  model('llama-3.1-405b-reasoning', 'Llama 3.1 405B (Reasoning)'),
  // Keep explicit selections on their original model even after it leaves the live catalog.
  model('llama-3.3-70b-versatile', 'Llama 3.3 70B (Versatile, legacy)', {
    deprecated: true,
    maxContextLength: 131_072,
    maxOutputTokens: 32_768,
  }),
  model('llama-3.1-8b-instant', 'Llama 3.1 8B (Instant)', {
    maxContextLength: 131_072,
    maxOutputTokens: 131_072,
  }),
  model('llava-v1.5-7b-4096-preview', 'Llava v1.5 7B (Preview)', {
    maxContextLength: 4_096,
    supportsTools: false,
  }),
  model('llama-3.2-1b-preview', 'Llama 3.2 1B (Preview)', { maxContextLength: 128_000 }),
  model('llama-3.2-3b-preview', 'Llama 3.2 3B (Preview)', { maxContextLength: 128_000 }),
  model('llama-3.2-11b-vision-preview', 'Llama 3.2 11B (Vision Preview)'),
  model('llama-3.2-90b-vision-preview', 'Llama 3.2 90B (Vision Preview)'),
  model('deepseek-r1-distill-llama-70b', 'DeepSeek R1 Distill Llama 70B', { maxContextLength: 128_000 }),
  model('llama-4-scout-17b-16e-instruct', 'Llama 4 Scout 17B (Instruct)', {
    id: 'groq/meta-llama/llama-4-scout-17b-16e-instruct',
    maxContextLength: 131_072,
    maxOutputTokens: 8_192,
  }),
  model('llama-4-maverick-17b-128e-instruct', 'Llama 4 Maverick 17B (Instruct)', {
    id: 'groq/meta-llama/llama-4-maverick-17b-128e-instruct',
    maxContextLength: 131_072,
    maxOutputTokens: 8_192,
  }),
  model('kimi-k2-instruct', 'Kimi K2 Instruct (Groq)', {
    id: 'groq/moonshotai/kimi-k2-instruct',
    maxContextLength: 131_072,
    maxOutputTokens: 16_384,
  }),
  model('openai/gpt-oss-120b', 'GPT OSS 120B (Groq)', {
    maxContextLength: 131_072,
    maxOutputTokens: 65_536,
  }),
  model('openai/gpt-oss-20b', 'GPT OSS 20B (Groq)', {
    maxContextLength: 131_072,
    maxOutputTokens: 65_536,
  }),
];
