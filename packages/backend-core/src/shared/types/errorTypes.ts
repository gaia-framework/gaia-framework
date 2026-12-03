export interface ErrorOptions {
  code?: string;
  details?: any;
  cause?: Error;
  expose?: boolean;
}

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code?: string;
  public readonly details?: any;
  public readonly cause?: Error;
  public readonly expose: boolean;

  constructor(
    statusCode: number,
    message: string,
    options?: ErrorOptions
  ) {
    super(message);

    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = options?.code;
    this.details = options?.details;
    this.cause = options?.cause;
    // AppError messages are part of the existing transport contract. Callers
    // handling untrusted upstream failures must opt out or sanitize first.
    this.expose = options?.expose ?? true;
  }

  toJSON() {
    return {
      error: this.message,
      code: this.code,
      status: this.statusCode,
      details: this.details,
    };
  }
}

export interface ApiErrorResponse {
  error: string;
  code?: string;
  status: number;
  details?: any;
}
