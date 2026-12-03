import { SpeechVoice, SpeechVoices, VoicePlatform } from "../../../domain/models/speech/SpeechVoices.js";
import { SpeechVoiceDto, SpeechVoicesDto, VoicePlatformDto, VoiceWithPlatformDto } from "../../dtos/speech/responses/SpeechVoicesDto.js";

export class SpeechVoiceMapper {
  static toDto(voice: SpeechVoice): SpeechVoiceDto {
    return {
      name: voice.name,
      gender: voice.gender,
      language: voice.language,
      metatadata: voice.metadata,
    };
  }

  static toDomain(dto: SpeechVoiceDto): SpeechVoice {
    return {
      name: dto.name,
      gender: dto.gender,
      language: dto.language,
      metadata: dto.metatadata,
    };
  }

  static toVoiceWithPlatformDto(voice: SpeechVoice, platform: string): VoiceWithPlatformDto {
    return {
      name: voice.name,
      gender: voice.gender,
      language: voice.language,
      platform: platform,
      metatadata: voice.metadata,
    };
  }

  static toPlatformDto(platform: VoicePlatform): VoicePlatformDto {
    return {
      name: platform.name,
      voices: platform.voices.map(SpeechVoiceMapper.toDto),
    };
  }

  static toPlatformDomain(dto: VoicePlatformDto): VoicePlatform {
    return {
      name: dto.name,
      voices: dto.voices.map(SpeechVoiceMapper.toDomain),
    };
  }

  static toSpeechVoicesDto(speechVoices: SpeechVoices): SpeechVoicesDto {
    return {
      platforms: speechVoices.platforms.map(SpeechVoiceMapper.toPlatformDto),
    };
  }

  static toSpeechVoicesDomain(dto: SpeechVoicesDto): SpeechVoices {
    return {
      platforms: dto.platforms.map(SpeechVoiceMapper.toPlatformDomain),
    };
  }
}