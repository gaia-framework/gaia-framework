import type { GenerateContentResponse } from '@google/genai';
import { googleUsage } from '../../../../services/chat/ProviderRequestUsage.js';
import type { InferenceResult, InferenceTelemetry } from '../../../../services/telemetry/InferenceTelemetry.js';

function outcome(response: GenerateContentResponse) {
  const finish = response.candidates?.[0]?.finishReason;

  if (finish === 'STOP' || finish === 'CONTINUATION') return 'completed';
  if (finish || response.promptFeedback?.blockReason) return 'incomplete';
  return undefined;
}

export function googleResult(response: GenerateContentResponse): InferenceResult {
  return { outcome: outcome(response) ?? 'incomplete', usage: googleUsage(response.usageMetadata) };
}

export function observeGoogleChunk(response: GenerateContentResponse, result: InferenceResult, attempt: InferenceTelemetry) {
  const parts = response.candidates?.[0]?.content?.parts;

  attempt.chunk(Array.isArray(parts) && parts.some(part => !!part?.text && !part.thought));
  result.outcome = outcome(response) ?? result.outcome;

  if (response.usageMetadata) result.usage = googleUsage(response.usageMetadata);
}
