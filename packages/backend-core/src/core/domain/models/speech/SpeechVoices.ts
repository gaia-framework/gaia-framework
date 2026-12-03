/**
 * Represents a text-to-speech (TTS) voice with a name and platform.
 */
export interface SpeechVoice {
  id?: string;
  name: string;
  gender: string;
  language: string;
  metadata?: Record<string, any>;
}

export interface VoicePlatform {
  name: string;
  voices: SpeechVoice[];
}

export interface SpeechVoices {
  platforms: VoicePlatform[];
}