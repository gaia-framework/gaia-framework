import type { VoicePendingRequest } from '../models/voice/VoiceRequestContext.js';

export class VoiceRequestConflictError extends Error {
  constructor(readonly current?: VoicePendingRequest) {
    super('This request changed. Review its current question and state.');
    this.name = 'VoiceRequestConflictError';
  }
}
