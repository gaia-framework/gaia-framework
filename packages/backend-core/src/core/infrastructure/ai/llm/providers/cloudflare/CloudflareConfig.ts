import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";

export const cloudflareModelInfo: LLMInfo[] = [
  {
    id: 'cloudflare/@cf/meta/llama-3-8b-instruct',
    providerModel: '@cf/meta/llama-3-8b-instruct',
    maxContextLength: 7_968,
    displayName: 'Llama 3.8B Instruct (Cloudflare)',
    provider: 'Cloudflare',
    supportsTools: false,
    type: 'llm',
    defaultSettings: {
      maxTokens: 500,
      temperature: 0.7
    }
  },
  {
    id: 'cloudflare/@cf/meta-llama/llama-2-7b-chat-hf-lora',
    providerModel: '@cf/meta-llama/llama-2-7b-chat-hf-lora',
    maxContextLength: 8_192,
    displayName: 'Llama 2.7B Chat HF Lora (Cloudflare)',
    provider: 'Cloudflare',
    supportsTools: false,
    type: 'llm',
    defaultSettings: {
      maxTokens: 500,
      temperature: 0.7
    }
  },
  {
    id: 'cloudflare/@hf/thebloke/llama-2-13b-chat-awq',
    providerModel: '@hf/thebloke/llama-2-13b-chat-awq',
    maxContextLength: 4_096,
    displayName: 'Llama 2.13B Chat AWQ (Cloudflare)',
    provider: 'Cloudflare',
    supportsTools: false,
    type: 'llm',
    defaultSettings: {
      maxTokens: 500,
      temperature: 0.7
    }
  },
  {
    id: 'cloudflare/@cf/qwen/qwen1.5-14b-chat-awq',
    providerModel: '@cf/qwen/qwen1.5-14b-chat-awq',
    maxContextLength: 7_500,
    displayName: 'Qwen 1.5 14B Chat AWQ (Cloudflare)',
    provider: 'Cloudflare',
    supportsTools: false,
    type: 'llm',
    defaultSettings: {
      maxTokens: 500,
      temperature: 0.7
    }
  },
  {
    id: 'cloudflare/@cf/qwen/qwen1.5-7b-chat-awq',
    providerModel: '@cf/qwen/qwen1.5-7b-chat-awq',
    maxContextLength: 20_000,
    displayName: 'Qwen 1.5 7B Chat AWQ (Cloudflare)',
    provider: 'Cloudflare',
    supportsTools: false,
    type: 'llm',
    defaultSettings: {
      maxTokens: 500,
      temperature: 0.7
    }
  },
  {
    id: 'cloudflare/@cf/google/gemma-7b-it-lora',
    providerModel: '@cf/google/gemma-7b-it-lora',
    maxContextLength: 3_500,
    displayName: 'Gemma 7B IT Lora (Cloudflare)',
    provider: 'Cloudflare',
    supportsTools: false,
    type: 'llm',
    defaultSettings: {
      maxTokens: 500,
      temperature: 0.7
    }
  },
  {
    id: 'cloudflare/@hf/google/gemma-7b-it',
    providerModel: '@hf/google/gemma-7b-it',
    maxContextLength: 8_192,
    displayName: 'Gemma 7B IT (Cloudflare)',
    provider: 'Cloudflare',
    supportsTools: false,
    type: 'llm',
    defaultSettings: {
      maxTokens: 500,
      temperature: 0.7
    }
  },
  {
    id: 'cloudflare/@cf/meta/llama-3.1-8b-instruct',
    providerModel: '@cf/meta/llama-3.1-8b-instruct',
    maxContextLength: 7_968,
    displayName: 'Llama 3.1 8B Instruct (Cloudflare)',
    provider: 'Cloudflare',
    supportsTools: false,
    type: 'llm',
    defaultSettings: {
      maxTokens: 1000,
      temperature: 0.7
    }
  },
  {
    id: 'cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    providerModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    displayName: 'Llama 3.3 70B Instruct Fast (Cloudflare)',
    provider: 'Cloudflare',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 24_000,
    defaultSettings: { maxTokens: 1024 },
  },
  {
    id: 'cloudflare/@cf/meta/llama-3.1-8b-instruct-fast',
    providerModel: '@cf/meta/llama-3.1-8b-instruct-fast',
    displayName: 'Llama 3.1 8B Instruct Fast (Cloudflare)',
    provider: 'Cloudflare',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 60_000,
    defaultSettings: { maxTokens: 1024 },
  },
  {
    id: 'cloudflare/@cf/openai/gpt-oss-20b',
    providerModel: '@cf/openai/gpt-oss-20b',
    displayName: 'GPT-OSS 20B (Cloudflare)',
    provider: 'Cloudflare',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 128_000,
    defaultSettings: { maxTokens: 1024 },
  }
];