export type SpeechSynthesisFailure =
  | 'configuration'
  | 'access'
  | 'quota'
  | 'validation'
  | 'moderation'
  | 'invalid_output'
  | 'timeout'
  | 'cancelled'
  | 'transport';

const failures: Record<SpeechSynthesisFailure, { status: number; message: string }> = {
  configuration: { status: 503, message: 'The speech provider is not configured.' },
  access: { status: 403, message: 'The speech provider denied access.' },
  quota: { status: 429, message: 'The speech provider quota is unavailable.' },
  validation: { status: 400, message: 'Invalid speech model, voice, or synthesis options.' },
  moderation: { status: 422, message: 'The speech provider declined this request.' },
  invalid_output: {
    status: 502,
    message: 'The speech provider returned invalid or oversized audio.',
  },
  timeout: {
    status: 504,
    message: 'Speech generation timed out; the provider outcome may be uncertain.',
  },
  cancelled: {
    status: 408,
    message: 'Speech generation was cancelled; the provider outcome may be uncertain.',
  },
  transport: { status: 502, message: 'The speech provider could not complete the request.' },
};

export class SpeechSynthesisError extends Error {
  readonly code: string;
  readonly statusCode: number;
  constructor(readonly category: SpeechSynthesisFailure) {
    super(failures[category].message);
    this.name = 'SpeechSynthesisError';
    this.code = `speech_synthesis_${category}`;
    this.statusCode = failures[category].status;
  }
}
