import { chatAttachmentLimits, type LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { getGpt6ResponsesModelProfile, getOpenAIModelCapabilities } from "./OpenAIModelCapabilities.js";
import { SupportedTool } from "../../../../../domain/models/tools/SupportedTool.js";

export type OpenAIApi = 'responses' | 'chat_completions';

export interface OpenAIModelInfo extends LLMInfo {
  api: OpenAIApi;
  supportsStructuredOutputs?: boolean;
  samplingParameters?: 'without_reasoning' | 'never';
}

function createGpt6ResponsesModel(providerModel: string, displayName: string): OpenAIModelInfo {
  return {
    id: `openai/${providerModel}`,
    providerModel,
    displayName,
    provider: 'OpenAI',
    type: 'llm',
    api: 'responses',
    ...getGpt6ResponsesModelProfile(),
  };
}

const openaiModelDefinitions: OpenAIModelInfo[] = [
  createGpt6ResponsesModel('gpt-6.2-sol', 'GPT-6.2 Sol (OpenAI)'),
  {
    ...createGpt6ResponsesModel('gpt-6.3-astra', 'GPT-6.3 Astra (OpenAI)'),
    inputModalities: ['text', 'image', 'audio', 'video'],
    supportsAgenticVideo: true,
  },
  createGpt6ResponsesModel('gpt-6.2-astra', 'GPT-6.2 Astra (OpenAI)'),
  createGpt6ResponsesModel('gpt-6.1-sol', 'GPT-6.1 Sol (OpenAI)'),
  createGpt6ResponsesModel('gpt-6.1-terra', 'GPT-6.1 Terra (OpenAI)'),
  createGpt6ResponsesModel('gpt-6-astra', 'GPT-6 Astra (OpenAI)'),
  createGpt6ResponsesModel('gpt-6-sol', 'GPT-6 Sol (OpenAI)'),
  createGpt6ResponsesModel('gpt-6-luna', 'GPT-6 Luna (OpenAI)'),
  {
    id: 'openai/gpt-4o-audio-preview',
    api: 'chat_completions',
    providerModel: 'gpt-4o-audio-preview',
    displayName: 'GPT-4o Audio Preview (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    maxContextLength: 128000,
    maxOutputTokens: 16384,
    defaultSettings: { maxTokens: 4000, temperature: 0.6 }
  },
  {
    id: 'openai/gpt-4o-mini-audio-preview',
    api: 'chat_completions',
    providerModel: 'gpt-4o-mini-audio-preview',
    displayName: 'GPT-4o Mini Audio Preview (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    maxContextLength: 128000,
    maxOutputTokens: 16384,
    defaultSettings: { maxTokens: 4000, temperature: 0.6 }
  },
  {
    id: 'openai/gpt-4o-mini-transcribe',
    api: 'chat_completions',
    providerModel: 'gpt-4o-mini-transcribe',
    displayName: 'GPT-4o Mini Transcribe (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    maxContextLength: 128000,
    maxOutputTokens: 16384,
    defaultSettings: { maxTokens: 4000, temperature: 0.6 }
  },
  {
    id: 'openai/gpt-4o-transcribe',
    api: 'chat_completions',
    providerModel: 'gpt-4o-transcribe',
    displayName: 'GPT-4o Transcribe (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    maxContextLength: 128000,
    maxOutputTokens: 16384,
    defaultSettings: { maxTokens: 4000, temperature: 0.6 }
  },
  {
    id: 'openai/gpt-5',
    api: 'responses',
    providerModel: 'gpt-5',
    displayName: 'GPT-5 (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5-mini',
    api: 'responses',
    providerModel: 'gpt-5-mini',
    displayName: 'GPT-5 Mini (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5-nano',
    api: 'responses',
    providerModel: 'gpt-5-nano',
    displayName: 'GPT-5 Nano (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5-chat-latest',
    api: 'responses',
    providerModel: 'gpt-5-chat-latest',
    displayName: 'GPT-5 Chat Latest (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5-pro-2025-10-06',
    api: 'responses',
    providerModel: 'gpt-5-pro-2025-10-06',
    displayName: 'GPT-5 Pro 2025-10-06 (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 272000
  },
  {
    id: 'openai/gpt-5-pro',
    api: 'responses',
    providerModel: 'gpt-5-pro',
    displayName: 'GPT-5 Pro (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 272000
  },
  {
    id: 'openai/gpt-5.1',
    api: 'responses',
    providerModel: 'gpt-5.1',
    displayName: 'GPT-5.1 (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5.1-2025-11-13',
    api: 'responses',
    providerModel: 'gpt-5.1-2025-11-13',
    displayName: 'GPT-5.1 2025-11-13 (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5.1-codex',
    api: 'responses',
    providerModel: 'gpt-5.1-codex',
    displayName: 'GPT-5.1 Codex Max (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5.1-codex-max',
    api: 'responses',
    providerModel: 'gpt-5.1-codex-max',
    displayName: 'GPT-5.1 Codex Max (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5.2',
    api: 'responses',
    providerModel: 'gpt-5.2',
    displayName: 'GPT-5.2 (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5.2-2025-12-11',
    api: 'responses',
    providerModel: 'gpt-5.2-2025-12-11',
    displayName: 'GPT-5.2 2025-12-11 (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5.2-pro',
    api: 'responses',
    providerModel: 'gpt-5.2-pro',
    displayName: 'GPT-5.2 Pro (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5.2-pro-2025-12-11',
    api: 'responses',
    providerModel: 'gpt-5.2-pro-2025-12-11',
    displayName: 'GPT-5.2 Pro 2025-12-11 (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5.2-codex',
    api: 'responses',
    providerModel: 'gpt-5.2-codex',
    displayName: 'GPT-5.2 Codex (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5.3-codex',
    api: 'responses',
    providerModel: 'gpt-5.3-codex',
    displayName: 'GPT-5.3 Codex (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5.4',
    api: 'responses',
    providerModel: 'gpt-5.4',
    displayName: 'GPT-5.4 (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 1050000,
    maxOutputTokens: 180000
  },
  {
    id: 'openai/gpt-5.4-2026-03-05',
    api: 'responses',
    providerModel: 'gpt-5.4-2026-03-05',
    displayName: 'GPT-5.4 2026-03-05 (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 1050000,
    maxOutputTokens: 180000
  },
  {
    id: 'openai/gpt-5.4-nano',
    api: 'responses',
    providerModel: 'gpt-5.4-nano',
    displayName: 'GPT-5.4 Nano (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5.4-mini',
    api: 'responses',
    supportsStructuredOutputs: true,
    providerModel: 'gpt-5.4-mini',
    displayName: 'GPT-5.4 Mini (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 400000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5.5',
    api: 'responses',
    providerModel: 'gpt-5.5',
    displayName: 'GPT-5.5 (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 1050000,
    maxOutputTokens: 180000
  },
  {
    id: 'openai/gpt-5.5-pro',
    api: 'responses',
    providerModel: 'gpt-5.5-pro',
    displayName: 'GPT-5.5 Pro (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    maxContextLength: 1050000,
    maxOutputTokens: 180000
  },
  {
    id: 'openai/gpt-5.6',
    api: 'responses',
    supportsStructuredOutputs: true,
    providerModel: 'gpt-5.6',
    displayName: 'GPT-5.6 (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    supportsReasoning: true,
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    maxContextLength: 1050000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5.6-sol',
    api: 'responses',
    supportsStructuredOutputs: true,
    providerModel: 'gpt-5.6-sol',
    displayName: 'GPT-5.6 Sol (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    supportsReasoning: true,
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    maxContextLength: 1050000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5.6-terra',
    api: 'responses',
    supportsStructuredOutputs: true,
    providerModel: 'gpt-5.6-terra',
    displayName: 'GPT-5.6 Terra (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    supportsReasoning: true,
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    maxContextLength: 1050000,
    maxOutputTokens: 128000
  },
  {
    id: 'openai/gpt-5.6-luna',
    api: 'responses',
    supportsStructuredOutputs: true,
    providerModel: 'gpt-5.6-luna',
    displayName: 'GPT-5.6 Luna (OpenAI)',
    provider: 'OpenAI',
    type: 'llm',
    supportsTools: true,
    supportsReasoning: true,
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    maxContextLength: 1050000,
    maxOutputTokens: 128000
  }
];

export const openaiModelInfo: OpenAIModelInfo[] = openaiModelDefinitions.map(model => ({
  ...model,
  ...(model.inputModalities?.includes('image') && {
    inputLimits: {
      ...chatAttachmentLimits,
      maxImages: 1500,
      ...(model.inputModalities.includes('audio') && {
        maxAudioDurationSeconds: 20 * 60,
        maxDecodedAudioBytes: 64 * 1024 * 1024,
      }),
    },
  }),
  ...getOpenAIModelCapabilities(model.providerModel),
}));

export class OpenAIModelNotSupportedError extends Error {
  readonly code = 'openai_model_not_supported';

  constructor(readonly modelId: string) {
    super(`OpenAI model definition not found: ${modelId}`);
    this.name = 'OpenAIModelNotSupportedError';
  }
}

export function requireOpenAIModelInfo(modelId: string): OpenAIModelInfo {
  const modelInfo = openaiModelInfo.find(candidate => candidate.id === modelId);

  if (!modelInfo) {
    throw new OpenAIModelNotSupportedError(modelId);
  }

  return modelInfo;
}

export const openAiTools: SupportedTool = {
  id: 'openai',
  description: 'OpenAI built-in tools',
  provider: 'openai',
  functions: [
    {
      name: 'code_interpreter',
      description: 'Run Python code and analyze data.',
      parameters: {},
    },
    {
      name: 'web_search_preview',
      description: 'Search the web for up-to-date information.',
      parameters: {},
    },
    {
      name: 'computer_use_preview',
      description: 'Preview computer use capabilities.',
      parameters: {},
    }
  ]
};
