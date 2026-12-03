import type { SpeechSynthesisResult } from '../../models/speech/SpeechSynthesis.js';

export interface SpeechAudioInspector {
  inspect(audio: Buffer): Promise<SpeechSynthesisResult>;
}
