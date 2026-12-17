import { RunContextContentUnsupportedError } from '../../../../../domain/errors/RunContextContentUnsupportedError.js';
import type { ResponsesTokenCountRequest } from '../OpenAIResponsesContextAdapter.js';
import { estimateTextRequestTokens } from './TextRequestTokenEstimator.js';

const unsupportedContentTypes = new Set([
  'input_image', 'input_file', 'input_audio', 'input_video', 'image_url',
  'file', 'image', 'audio', 'video', 'output_audio', 'image_generation_call', 'computer_screenshot', 'item_reference',
]);

/**
 * Validate media before estimating the complete text envelope. Opaque provider
 * state retains the byte estimate because its decoded cost is unknown.
 */
export function estimateResponsesRequestTokens(request: ResponsesTokenCountRequest, signal?: AbortSignal): number {
  return estimateResponsesModelTokens(request, undefined, signal);
}

export function estimateResponsesModelTokens(request: ResponsesTokenCountRequest, baseModel?: string, signal?: AbortSignal): number {
  signal?.throwIfAborted();
  if (containsUncountableContent(request)) throw new RunContextContentUnsupportedError();

  return estimateTextRequestTokens(request, baseModel, signal);
}

function containsUncountableContent(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(containsUncountableContent);

  const record = value as Record<string, unknown>;
  return (typeof record.type === 'string' && unsupportedContentTypes.has(record.type))
    || Object.values(record).some(containsUncountableContent);
}
