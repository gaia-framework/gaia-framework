import { AppError } from '../types/errorTypes.js';

/** The provider returned a definitive rejection; a transport timeout must never use this type. */
export class ExternalProviderRejection extends AppError {
  readonly retryAfterSeconds?: number;

  constructor(statusCode: number, message: string, code: string, retryAfterSeconds?: number) {
    const boundedRetry = retryAfterSeconds !== undefined && Number.isFinite(retryAfterSeconds)
      ? Math.max(1, Math.min(3600, Math.ceil(retryAfterSeconds))) : undefined;
    super(
      statusCode,
      message,
      { code, details: boundedRetry !== undefined ? { retryAfterSeconds: boundedRetry } : undefined }
    );
    this.retryAfterSeconds = boundedRetry;
  }
}

/** The provider accepted a write but rejected a later confirmation read.
 * Reconnect the account without classifying the write as rejected or retrying it.
 */
export class ConfirmationAuthorizationError extends AppError {
  constructor(cause: ExternalProviderRejection) {
    super(502, 'Reconnect and check the destination before requesting another copy.', { cause });
  }
}
