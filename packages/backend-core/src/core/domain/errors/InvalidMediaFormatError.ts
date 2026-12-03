export class InvalidMediaFormatError extends Error {
  readonly code = "invalid_media";
  readonly statusCode = 422;

  constructor(message = "The supplied media format is not supported", options?: { cause?: unknown }) {
    super(message, options);
    this.name = "InvalidMediaFormatError";
  }
}
