import { ContentMediaStorageError } from "../../errors/ContentMediaStorageError.js";

type JsonObject = Record<string, unknown>;

export function assertNoResolvedMediaForPersistence(value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach(assertNoResolvedMediaForPersistence);
    return;
  }
  if (!isPlainObject(value)) return;

  if (isResolvedContentMedia(value) || hasInlineProviderMedia(value)) {
    throw new ContentMediaStorageError("Resolved media cannot be persisted");
  }

  Object.values(value).forEach(assertNoResolvedMediaForPersistence);
}

function isResolvedContentMedia(value: JsonObject): boolean {
  return (value.type === "image" || value.type === "video" || value.type === "audio"
    || value.type === "document" || value.type === "file")
    && (typeof value.url === "string" || value.url instanceof Uint8Array);
}

/** Tag untyped read results in checkpoints. A timestamp and mediaId alone can also be ordinary tool data. */
export function providerMediaType(value: JsonObject): 'image' | 'audio' | undefined {
  if (value.type === 'input_image' || value.type === 'video_read_frame') return 'image';
  if (value.type === 'input_audio' || value.type === 'video_read_audio') return 'audio';
  if (value.type !== undefined) return undefined;

  if (typeof value.timestamp_seconds === 'number' && typeof value.image_url === 'string') return 'image';
  if (typeof value.start_seconds === 'number' && typeof value.audio_url === 'string') return 'audio';

  return undefined;
}

export function hasInlineProviderMedia(value: JsonObject): boolean {
  return !!providerMediaType(value) && ('image_url' in value || 'audio_url' in value);
}

function isPlainObject(value: unknown): value is JsonObject {
  return !!value && typeof value === "object" && !ArrayBuffer.isView(value) && !(value instanceof Date);
}
