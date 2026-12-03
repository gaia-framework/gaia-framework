import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";

export const nvidiaModelInfo: LLMInfo[] = [
  {
    id: 'nvidia/nvidia/nemotron-3.5-lightning-30b-a3b',
    providerModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    displayName: 'Nemotron 3.5 Lightning',
    provider: 'Nvidia',
    type: 'llm',
    defaultSettings: { maxTokens: 1024, temperature: 0.2 },
  },
  {
    id: 'nvidia/nvidia/nemotron-3.5-bolt-e4b',
    providerModel: 'nvidia/nemotron-3.5-bolt-e4b',
    displayName: 'Nemotron 3.5 Bolt',
    provider: 'Nvidia',
    type: 'llm',
    defaultSettings: { maxTokens: 1024, temperature: 0.2 },
  },
  {
    id: 'nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b',
    providerModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    displayName: 'Nemotron 3.5 Super VL',
    provider: 'Nvidia',
    type: 'llm',
    defaultSettings: { maxTokens: 1024, temperature: 0.2 },
  },
];
