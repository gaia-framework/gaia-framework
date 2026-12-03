export interface SpeechVoiceDto {
  name: string;
  gender: string;
  language: string;
  metatadata?: Record<string, any>;
}

export interface VoicePlatformDto {
  name: string;
  voices: SpeechVoiceDto[];
}

export interface SpeechVoicesDto {
  platforms: VoicePlatformDto[];
}

export interface VoiceWithPlatformDto extends SpeechVoiceDto {
  platform: string;
}