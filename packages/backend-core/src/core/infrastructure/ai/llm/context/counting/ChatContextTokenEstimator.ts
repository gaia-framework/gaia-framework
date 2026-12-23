import { RunContextContentUnsupportedError } from '../../../../../domain/errors/RunContextContentUnsupportedError.js';
import { estimateTextRequestTokens } from './TextRequestTokenEstimator.js';

/** Conservative text-only fallback for endpoints without a token-count API. */
export function estimateChatRequestTokens(request: unknown, baseModel?: string): number {
  if (containsMedia(request)) {
    // URL and file identifiers do not reveal decoded media cost. Do not silently
    // treat them as ordinary text when enforcing a model's context window.
    throw new RunContextContentUnsupportedError();
  }

  return estimateTextRequestTokens(request, baseModel);
}

function containsMedia(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;

  if (Array.isArray(value)) return value.some(containsMedia);

  const record = value as Record<string, unknown>;
  const type = record.type;

  return type === 'image_url' || type === 'video_url' || type === 'input_audio' || type === 'file'
    || type === 'image' || type === 'document'
    || Object.values(record).some(containsMedia);
}
