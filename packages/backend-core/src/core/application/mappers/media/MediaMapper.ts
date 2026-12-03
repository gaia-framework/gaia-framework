import { Media } from "../../../domain/models/media/index.js";
import { MediaDto } from "../../dtos/media/responses/MediaDto.js";

export class MediaMapper {
  static toDto(media: Media, delivery: { url: string; expiresAt: Date }): MediaDto {
    return {
      id: media.id,
      type: media.type,
      mimeType: media.mimeType,
      fileName: media.fileName,
      origin: media.origin,
      signedUrl: delivery.url,
      signedUrlExpiresAt: delivery.expiresAt.toISOString(),
      duration: media.duration,
      resolution: media.resolution,
      fileSize: media.fileSize,
      metadata: media.metadata,
      listedAt: media.listedAt?.toISOString() ?? null,
      status: media.status,
      createdAt: media.createdAt.toISOString(),
      updatedAt: media.updatedAt.toISOString(),
      generationModel: media.generationModel,
      prompt: media.prompt,
    };
  }
}
