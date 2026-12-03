import { VoiceCloneFile } from '../../models/speech/VoiceCloneFile.js';
import { ClonedVoiceResult } from '../../models/voices/ClonedVoiceResult.js';
import { BaseSpeechProvider } from './BaseSpeechProvider.js';
import { VoiceCloningAvailability } from '../../models/voices/VoiceCloning.js';

export interface CloneVoiceParams {
  name: string;
  files: VoiceCloneFile[];
  description?: string;
  metadata?: string;
}

/**
 * Interface for speech cloning providers.
 *
 * Implementations of this interface are responsible for handling the cloning of voices
 * using one or more audio files and associated metadata. This is typically used for
 * integrating with third-party voice cloning platforms (e.g., ElevenLabs).
 *
 * @extends BaseSpeechProvider
 */
export interface SpeechCloningProvider extends BaseSpeechProvider {
  getAvailability?(): Promise<VoiceCloningAvailability>;
  deleteVoice?(voiceId: string): Promise<void>;

  /**
   * Clones a new voice using the provided audio files and metadata.
   *
   * @param params - Parameters for cloning the voice, including name, files, optional description, and metadata.
   * @returns A promise that resolves to a ClonedVoiceResult containing details about the cloned voice.
   *
   * @throws Error if the cloning operation fails or if provider/platform limits are reached.
   */
  cloneVoice(params: CloneVoiceParams): Promise<ClonedVoiceResult>;
}
