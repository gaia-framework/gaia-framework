import { SpeechVoices } from '../../../domain/models/speech/SpeechVoices.js';
import { VoiceCloneFile } from '../../../domain/models/speech/VoiceCloneFile.js';
import { UserVoice } from '../../../domain/models/voices/UserVoice.js';

import { VoiceCloningAvailability } from '../../../domain/models/voices/VoiceCloning.js';

export interface VoiceAppService {
  listOwnedVoices(userId: string): Promise<UserVoice[]>;
  cloningAvailability(provider?: string): Promise<VoiceCloningAvailability>;
  deleteVoice(userId: string, id: string): Promise<void>;
  list(userId: string): Promise<SpeechVoices>;
  cloneVoice(
    userId: string,
    description: string,
    name: string,
    files: VoiceCloneFile[],
    labels?: string,
    provider?: string,
  ): Promise<UserVoice>;
}
