import { withTextRequestOverhead } from '../../../../../domain/services/chat/TextRequestBudget.js';
import { get_encoding, get_encoding_name_for_model, type Tiktoken, type TiktokenEncoding, type TiktokenModel } from 'tiktoken';

const encoders = new Map<TiktokenEncoding, Tiktoken>();

/** Use resolved base-model metadata for known encodings and a local estimate otherwise. */
export function estimateTextRequestTokens(request: unknown, baseModel?: string, signal?: AbortSignal): number {
  signal?.throwIfAborted();

  const serialized = JSON.stringify(request) ?? 'null';
  if (hasOpaqueState(request)) return Buffer.byteLength(serialized, 'utf8') + 64;

  // Match the admission tokenizer for unmapped text. This does not identify the
  // provider's tokenizer. A byte per token can reject even a short first turn.
  const encoding = knownEncoding(baseModel) ?? 'o200k_base';

  let encoder = encoders.get(encoding);

  if (!encoder) {
    encoder = get_encoding(encoding);
    encoders.set(encoding, encoder);
  }

  const tokens = encoder.encode_ordinary(serialized).length;

  signal?.throwIfAborted();

  // Serialized JSON is not provider wire framing. Keep headroom and label this
  // estimate separately from provider-reported usage and native token counts.
  return withTextRequestOverhead(tokens);
}

function knownEncoding(baseModel?: string): TiktokenEncoding | undefined {
  if (!baseModel) return undefined;

  try {
    return get_encoding_name_for_model(baseModel as TiktokenModel);
  } catch {
    // Published upstream mapping for versions newer than our JS package.
    // https://github.com/openai/tiktoken/blob/main/tiktoken/model.py
    // Deliberately does not guess a GPT-6 encoding.
    return /^gpt-5(?:[.-]|$)/.test(baseModel) ? 'o200k_base' : undefined;
  }
}

function hasOpaqueState(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;

  if (Array.isArray(value)) return value.some(hasOpaqueState);

  const record = value as Record<string, unknown>;

  return record.encrypted_content != null || record.type === 'compaction'
    || Object.values(record).some(hasOpaqueState);
}
