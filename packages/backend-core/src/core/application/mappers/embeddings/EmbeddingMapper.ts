import { EmbeddingModelInfo } from "../../../domain/models/embeddings/EmbeddingModelInfo.js";
import { TextEmbedding } from "../../../domain/models/embeddings/TextEmbedding.js";
import { EmbeddingModelInfoDto } from "../../dtos/embeddings/responses/EmbeddingModelInfoDto.js";
import { EmbeddingDto } from "../../dtos/index.js";

export class EmbeddingMapper {
  static toDto(textEmbedding: TextEmbedding): EmbeddingDto {
    return {
      id: textEmbedding.id,
      text: textEmbedding.text,
      chunkIndex: textEmbedding.chunkIndex,
      chunkGroupId: textEmbedding.chunkGroupId,
      embedding: textEmbedding.embedding,
      createdAt: textEmbedding.createdAt,
      updatedAt: textEmbedding.updatedAt,
      userId: textEmbedding.userId,
      model: textEmbedding.model,
      dimension: textEmbedding.dimension,
      embeddingSpaceKey: textEmbedding.embeddingSpaceKey,
      projectionGenerationId: textEmbedding.projectionGenerationId,
    };
  }

  static toDomain(dto: EmbeddingDto): TextEmbedding {
    return {
      id: dto.id,
      text: dto.text,
      chunkIndex: dto.chunkIndex,
      chunkGroupId: dto.chunkGroupId,
      embedding: dto.embedding,
      createdAt: dto.createdAt,
      updatedAt: dto.updatedAt,
      userId: dto.userId,
      model: dto.model,
      dimension: dto.dimension,
      embeddingSpaceKey: dto.embeddingSpaceKey,
      projectionGenerationId: dto.projectionGenerationId,
    };
  }

  static toModelInfoDto(modelInfo: EmbeddingModelInfo): EmbeddingModelInfoDto {
    return {
      id: modelInfo.id,
      providerModel: modelInfo.providerModel,
      name: modelInfo.providerModel,
      displayName: modelInfo.displayName,
      defaultDimension: modelInfo.defaultDimension ?? modelInfo.dimension,
      supportedDimensions: modelInfo.supportedDimensions ?? (modelInfo.dimension ? [modelInfo.dimension] : []),
      modalities: modelInfo.modalities ?? ["text"],
      supportedPurposes: modelInfo.supportedPurposes ?? ["document", "query"],
      dimension: modelInfo.dimension ?? modelInfo.defaultDimension,
      provider: modelInfo.provider,
      type: 'embedding'
    };
  }

  static toModelInfoDomain(dto: EmbeddingModelInfoDto): EmbeddingModelInfo {
    return {
      id: dto.id,
      providerModel: dto.providerModel,
      displayName: dto.displayName,
      defaultDimension: dto.defaultDimension ?? dto.dimension,
      supportedDimensions: dto.supportedDimensions ?? (dto.dimension ? [dto.dimension] : []),
      modalities: dto.modalities ?? ["text"],
      supportedPurposes: dto.supportedPurposes ?? ["document", "query"],
      dimension: dto.dimension,
      provider: dto.provider,
      type: 'embedding'
    };
  }
}
