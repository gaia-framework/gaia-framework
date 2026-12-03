import { RunContextContentUnsupportedError } from '../../../../../domain/errors/RunContextContentUnsupportedError.js';
import type { ResponsesTokenCountRequest } from '../OpenAIResponsesContextAdapter.js';

const unsupportedContentTypes = new Set([
  'input_image', 'input_file', 'input_audio', 'input_video', 'image_url',
  'file', 'image', 'audio', 'video', 'output_audio', 'image_generation_call', 'computer_screenshot', 'item_reference',
]);

/**
 * Azure's Responses token-count endpoint does not support every deployed model.
 * Count the complete text envelope in UTF-8 bytes with framing headroom instead.
 * Opaque reasoning/compaction ciphertext is counted as serialized bytes: its
 * decoded token cost is unknown, so operators must retain model-window headroom.
 * This estimate is not an exact count or a strict bound for opaque provider state.
 */
export function estimateResponsesRequestTokens(request: ResponsesTokenCountRequest, signal?: AbortSignal): number {
  signal?.throwIfAborted();
  if (containsUncountableContent(request)) throw new RunContextContentUnsupportedError();

  return Buffer.byteLength(JSON.stringify(request), 'utf8') + 64;
}

function containsUncountableContent(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(containsUncountableContent);

  const record = value as Record<string, unknown>;
  return (typeof record.type === 'string' && unsupportedContentTypes.has(record.type))
    || Object.values(record).some(containsUncountableContent);
}
