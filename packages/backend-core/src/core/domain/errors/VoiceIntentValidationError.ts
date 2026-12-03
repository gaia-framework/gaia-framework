/** A fixed application validation reason, safe to persist without model output or user text. */
export class VoiceIntentValidationError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'VoiceIntentValidationError';
  }
}
