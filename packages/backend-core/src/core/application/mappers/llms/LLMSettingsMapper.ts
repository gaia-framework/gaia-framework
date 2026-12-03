import { LLMSettings } from '../../../domain/models/llms/LLMSettings.js';
import { LLMSettingsDto } from '../../dtos/llms/LLMSettingsDto.js';

/**
 * A mapper class for converting between `LLMSettings` and `LLMSettingsDto`.
 */
export class LLMSettingsMapper {
  static toDto(settings: LLMSettings): LLMSettingsDto {
    return {
      temperature: settings.temperature,
      maxTokens: settings.maxTokens,
      topP: settings.topP,
      frequencyPenalty: settings.frequencyPenalty,
      presencePenalty: settings.presencePenalty,
      reasoningEffort: settings.reasoningEffort,
    };
  }

  static toDomain(dto: LLMSettingsDto): LLMSettings {
    return {
      temperature: dto.temperature,
      maxTokens: dto.maxTokens,
      topP: dto.topP,
      frequencyPenalty: dto.frequencyPenalty,
      presencePenalty: dto.presencePenalty,
      reasoningEffort: dto.reasoningEffort,
    };
  }
}
