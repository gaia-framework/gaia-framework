import { LLMInfo } from "../../../domain/models/llms/LLMInfo.js";
import { LLMInfoDto } from "../../dtos/llms/responses/LLMInfoDto.js";

/**
 * A mapper class for converting between `LLMInfo` domain objects and `LLMInfoDto` data transfer objects.
 */
export class LLMInfoMapper {
  static toDto(modelInfo: LLMInfo): LLMInfoDto {
    return {
      id: modelInfo.id,
      providerModel: modelInfo.providerModel,
      displayName: modelInfo.displayName,
      provider: modelInfo.provider,
      type: modelInfo.type,
      maxContextLength: modelInfo.maxContextLength,
      maxOutputTokens: modelInfo.maxOutputTokens,
      ...(modelInfo.supportsTools !== undefined && {
        supportsTools: modelInfo.supportsTools,
      }),
      ...(modelInfo.supportsConversationalImageEditing !== undefined && {
        supportsConversationalImageEditing: modelInfo.supportsConversationalImageEditing,
      }),
      ...(modelInfo.supportsReasoning !== undefined && {
        supportsReasoning: modelInfo.supportsReasoning,
      }),
      ...(modelInfo.supportedReasoningEfforts !== undefined && {
        supportedReasoningEfforts: [...modelInfo.supportedReasoningEfforts],
      }),
      ...(modelInfo.supportsVideoInput !== undefined && { supportsVideoInput: modelInfo.supportsVideoInput }),
      ...(modelInfo.supportsAgenticVideo !== undefined && { supportsAgenticVideo: modelInfo.supportsAgenticVideo }),
      ...(modelInfo.inputModalities !== undefined && {
        inputModalities: modelInfo.inputModalities,
      }),
      ...(modelInfo.outputModalities !== undefined && {
        outputModalities: modelInfo.outputModalities,
      }),
      defaultSettings: modelInfo.defaultSettings
    };
  }

  static toDomain(dto: LLMInfoDto): LLMInfo {
    return {
      id: dto.id,
      providerModel: dto.providerModel,
      displayName: dto.displayName,
      provider: dto.provider,
      type: dto.type,
      maxContextLength: dto.maxContextLength,
      maxOutputTokens: dto.maxOutputTokens,
      ...(dto.supportsTools !== undefined && {
        supportsTools: dto.supportsTools,
      }),
      ...(dto.supportsConversationalImageEditing !== undefined && {
        supportsConversationalImageEditing: dto.supportsConversationalImageEditing,
      }),
      ...(dto.supportsReasoning !== undefined && {
        supportsReasoning: dto.supportsReasoning,
      }),
      ...(dto.supportedReasoningEfforts !== undefined && {
        supportedReasoningEfforts: [...dto.supportedReasoningEfforts],
      }),
      ...(dto.supportsVideoInput !== undefined && { supportsVideoInput: dto.supportsVideoInput }),
      ...(dto.supportsAgenticVideo !== undefined && { supportsAgenticVideo: dto.supportsAgenticVideo }),
      ...(dto.inputModalities !== undefined && {
        inputModalities: dto.inputModalities,
      }),
      ...(dto.outputModalities !== undefined && {
        outputModalities: dto.outputModalities,
      }),
      defaultSettings: dto.defaultSettings
    };
  }
}
