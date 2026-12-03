export type SpeechRecognitionFailureCategory =
  | "configuration"
  | "authentication"
  | "rate_limit"
  | "rejection"
  | "no_match"
  | "provider_unavailable"
  | "transport"
  | "timeout"
  | "cancelled"
  | "invalid_response";

export interface SpeechRecognitionFailureDetails {
  readonly code: string;
  readonly category: SpeechRecognitionFailureCategory;
  readonly message: string;
  readonly retryable: boolean;
  readonly statusCode: number;
}

export class SpeechRecognitionError extends Error implements SpeechRecognitionFailureDetails {
  readonly code: string;
  readonly category: SpeechRecognitionFailureCategory;
  readonly retryable: boolean;
  readonly statusCode: number;

  constructor(details: SpeechRecognitionFailureDetails, options?: { cause?: unknown }) {
    super(details.message, options);
    this.name = "SpeechRecognitionError";
    this.code = details.code;
    this.category = details.category;
    this.retryable = details.retryable;
    this.statusCode = details.statusCode;
  }
}
