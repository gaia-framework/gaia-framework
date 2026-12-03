import { TranscriptionContext } from '../../../../domain/models/speech/Transcription.js';

export interface RecognizeSpeechDto extends TranscriptionContext {
  platform?: string;
  model?: string;
  stream?: boolean;
}
