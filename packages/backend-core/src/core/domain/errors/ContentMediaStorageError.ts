export class ContentMediaStorageError extends Error {
  readonly code = "content_storage_unavailable";
  readonly category = "storage_unavailable";
  readonly statusCode = 503;

  constructor(message = "Required content media could not be stored", options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ContentMediaStorageError";
  }
}
