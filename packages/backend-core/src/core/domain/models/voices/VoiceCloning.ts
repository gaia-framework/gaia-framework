export interface VoiceCloningAvailability {
  available: boolean;
  reason?: string;
}

export class VoiceManagementError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409 | 503,
    message: string,
  ) {
    super(message);
  }
}
