import { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { getAnthropicReasoningEfforts } from "./AnthropicModelCapabilities.js";

export const anthropicModelInfo: LLMInfo[] = [
  createAdaptiveClaudeModel('claude-fable-5-2', 'Claude Fable 5.2'),
  createAdaptiveClaudeModel('claude-opus-5-6', 'Claude Opus 5.6'),
  createAdaptiveClaudeModel('claude-sonnet-5-6', 'Claude Sonnet 5.6'),
  createAdaptiveClaudeModel('claude-opus-5-5', 'Claude Opus 5.5'),
  createAdaptiveClaudeModel('claude-sonnet-5-5', 'Claude Sonnet 5.5'),
  createAdaptiveClaudeModel('claude-haiku-5-5', 'Claude Haiku 5.5'),
  createAdaptiveClaudeModel('claude-fable-5-1', 'Claude Fable 5.1'),
  {
    id: 'anthropic/claude-haiku-4-5-20251001',
    providerModel: 'claude-haiku-4-5-20251001',
    displayName: 'Claude Haiku 4.5 20251001',
    provider: 'Anthropic',
    type: 'llm',
    supportsTools: true,
    supportsInstructions: true,
    maxContextLength: 200000,
    maxOutputTokens: 64000
  },
  {
    id: 'anthropic/claude-haiku-4-5',
    providerModel: 'claude-haiku-4-5',
    displayName: 'Claude Haiku 4.5',
    provider: 'Anthropic',
    type: 'llm',
    supportsTools: true,
    supportsInstructions: true,
    maxContextLength: 200000,
    maxOutputTokens: 64000
  },
  createAdaptiveClaudeModel('claude-opus-4-8', 'Claude Opus 4.8'),
  createAdaptiveClaudeModel('claude-opus-4-7', 'Claude Opus 4.7'),
  createAdaptiveClaudeModel('claude-opus-4-6', 'Claude Opus 4.6'),
  createAdaptiveClaudeModel('claude-sonnet-4-6', 'Claude Sonnet 4.6'),
  createAdaptiveClaudeModel('claude-sonnet-5', 'Claude Sonnet 5'),
  createAdaptiveClaudeModel('claude-opus-5', 'Claude Opus 5'),
  createAdaptiveClaudeModel('claude-fable-5', 'Claude Fable 5'),
];

function createAdaptiveClaudeModel(providerModel: string, displayName: string): LLMInfo {
  return {
    id: `anthropic/${providerModel}`,
    providerModel,
    displayName,
    provider: 'Anthropic',
    type: 'llm',
    supportsTools: true,
    supportsInstructions: true,
    supportsReasoning: true,
    supportedReasoningEfforts: getAnthropicReasoningEfforts(providerModel),
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    maxContextLength: 1_000_000,
    maxOutputTokens: 128_000,
  };
}
