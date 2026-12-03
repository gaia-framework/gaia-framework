export interface SpeechVoice {
  name: string;
  gender: string;
  language: string;
}

export interface VoicePlatform {
  name: string;
  voices: SpeechVoice[];
}

export interface VoiceWithPlatform extends SpeechVoice {
  platform: string;
}