import type { GenerateContentConfig } from '@google/genai';
import type { LLMResponseOptions } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import { createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import { getGoogleModelProfile } from './GoogleConfig.js';
import { supportsVertexStructuredOutput } from './VertexChatProfiles.js';

// Configured text profiles explicitly listed in Google's structured-output model table.
const STRUCTURED_MODELS = new Set([
  'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-helium',
  'gemini-3.8-flash', 'gemini-3.6-flash',
  'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.1-pro-preview',
]);

export function supportsGoogleStructuredOutput(model: string): boolean {
  if (model.startsWith('vertex/')) return supportsVertexStructuredOutput(model);
  const profile = getGoogleModelProfile(model);

  return profile !== undefined && STRUCTURED_MODELS.has(profile.info.providerModel);
}

export function googleStructuredOutputConfig(
  model: string,
  outputSchema: LLMResponseOptions['outputSchema'],
  hasTools: boolean,
): Pick<GenerateContentConfig, 'responseMimeType' | 'responseJsonSchema'> {
  if (!outputSchema) return {};

  if (!supportsGoogleStructuredOutput(model) || hasTools) {
    throw createAIExecutionFailure('provider_request_rejected');
  }

  return { responseMimeType: 'application/json', responseJsonSchema: outputSchema.schema };
}
