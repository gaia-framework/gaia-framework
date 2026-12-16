import { Media } from "../../../domain/models/media/index.js";
import { MediaDto } from "../../dtos/media/responses/MediaDto.js";

// Music descriptions can contain a Markdown score. Keep the stored result intact and
// provide plain text for native players and copy actions, without the score's control fields.
function displayMetadata(media: Media) {
  if (!media.metadata) return media.metadata;
  const metadata = { ...media.metadata };
  delete metadata.musicContinuation;
  if (media.type !== 'audio' || metadata.music !== true || typeof metadata.songText !== 'string') {
    return metadata;
  }

  const [heading, ...lines] = metadata.songText.split(/\r?\n/);
  if (!heading.startsWith('# ') || !heading.slice(2).trim()) return metadata;

  metadata.songTitle = heading.slice(2).trim();
  const text = lines
    .filter(line => !/^>\s*(?:is_full_song|is_instrumental|duration_secs|mosic):\s*(?:true|false|\d+(?:\.\d+)?)\s*$/i.test(line))
    .map(line => line.replace(/^>\s*bpm:\s*(\d+)\s*$/i, '$1 BPM').replace(/^(?:> |## )/, ''))
    .join('\n').trim();
  if (text) metadata.songText = text;
  else delete metadata.songText;
  return metadata;
}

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
      metadata: displayMetadata(media),
      listedAt: media.listedAt?.toISOString() ?? null,
      status: media.status,
      createdAt: media.createdAt.toISOString(),
      updatedAt: media.updatedAt.toISOString(),
      generationModel: media.generationModel,
      prompt: media.prompt,
    };
  }
}
