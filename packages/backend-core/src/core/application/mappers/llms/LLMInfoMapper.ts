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
      ...(modelInfo.supportedHostedTools && { supportedHostedTools: [...modelInfo.supportedHostedTools] }),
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
      ...(modelInfo.supportsAgenticVideo !== undefined && { supportsAgenticVideo: modelInfo.supportsAgenticVideo }),
      ...(modelInfo.supportsFastMode && { supportsFastMode: true }),
      ...(modelInfo.videoUnderstanding && { videoUnderstanding: modelInfo.videoUnderstanding }),
      ...(modelInfo.inputLimits && { inputLimits: { ...modelInfo.inputLimits } }),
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
      ...(dto.supportedHostedTools && { supportedHostedTools: [...dto.supportedHostedTools] }),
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
      ...(dto.supportsAgenticVideo !== undefined && { supportsAgenticVideo: dto.supportsAgenticVideo }),
      ...(dto.supportsFastMode && { supportsFastMode: true }),
      ...(dto.videoUnderstanding && { videoUnderstanding: dto.videoUnderstanding }),
      ...(dto.inputLimits && { inputLimits: { ...dto.inputLimits } }),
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
