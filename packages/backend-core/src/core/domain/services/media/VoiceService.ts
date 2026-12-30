import { SpeechVoices } from '../../models/speech/SpeechVoices.js';
import { VoiceCloneFile } from '../../models/speech/VoiceCloneFile.js';
import { UserVoice } from '../../models/voices/UserVoice.js';

import { VoiceCloningAvailability } from '../../models/voices/VoiceCloning.js';

export interface VoiceService {
  listOwnedVoices(userId: string): Promise<UserVoice[]>;
  cloningAvailability(provider?: string): Promise<VoiceCloningAvailability>;
  deleteVoice(userId: string, id: string): Promise<void>;
  listVoices(userId: string, providers?: readonly string[]): Promise<SpeechVoices>;
  cloneVoice(
    userId: string,
    description: string,
    name: string,
    files: VoiceCloneFile[],
    labels?: string,
    provider?: string,
  ): Promise<UserVoice>;
}
