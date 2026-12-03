export interface SpeechSynthesisOptions {
  abortSignal?: AbortSignal;
}

/** Original complete-file audio; metadata describes these bytes, not a desired conversion. */
export interface SpeechSynthesisResult {
  audio: Buffer;
  mimeType: string;
  extension: string;
}

export const MAX_SYNTHESIS_AUDIO_BYTES = 32 * 1024 * 1024;
