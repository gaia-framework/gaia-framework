import { ContentMediaStorageError } from "../../errors/ContentMediaStorageError.js";

type JsonObject = Record<string, unknown>;

export function assertNoResolvedMediaForPersistence(value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach(assertNoResolvedMediaForPersistence);
    return;
  }
  if (!isPlainObject(value)) return;

  if (isResolvedContentMedia(value) || isResolvedProviderImage(value)) {
    throw new ContentMediaStorageError("Resolved media cannot be persisted");
  }

  Object.values(value).forEach(assertNoResolvedMediaForPersistence);
}

function isResolvedContentMedia(value: JsonObject): boolean {
  return (value.type === "image" || value.type === "video" || value.type === "audio"
    || value.type === "document" || value.type === "file")
    && (typeof value.url === "string" || value.url instanceof Uint8Array);
}

function isResolvedProviderImage(value: JsonObject): boolean {
  return value.type === "input_image" && typeof value.image_url === "string";
}

function isPlainObject(value: unknown): value is JsonObject {
  return !!value && typeof value === "object" && !ArrayBuffer.isView(value) && !(value instanceof Date);
}
