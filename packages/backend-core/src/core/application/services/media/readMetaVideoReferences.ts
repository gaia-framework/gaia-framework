import type { MediaAppService } from './MediaAppService.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { META_VIDEO_REFERENCE_LIMITS as limits } from '../../../domain/models/videos/MetaVideoModels.js';
import {
  type ResolvedVideoReference,
  throwIfVideoAborted,
  VideoGenerationFailure,
  type VideoGenerationOptions,
} from '../../../domain/models/videos/VideoGenerationRequest.js';

function referenceLimit(): VideoGenerationFailure {
  return new VideoGenerationFailure('video_reference_limit', 413, 'Choose references totaling at most 128 MiB.');
}

/** Resolve owner-scoped originals in order. Never pass a signed library URL to the provider. */
export async function readMetaVideoReferences(
  media: MediaAppService,
  options: VideoGenerationOptions,
  owner: string,
  signal?: AbortSignal,
): Promise<ResolvedVideoReference[]> {
  const remaining = {
    image: limits.maxImages,
    audio: limits.maxAudio,
    video: limits.maxVideos + (options.operation === 'extend' ? 1 : 0),
  };
  let available = limits.maxTotalBytes;
  const resolved: ResolvedVideoReference[] = [];

  try {
    for (const reference of options.references ?? []) {
      throwIfVideoAborted(signal);
      const item = await media.getMedia(reference.mediaId, owner);
      if (item.type !== 'video' && item.type !== 'image' && item.type !== 'audio') {
        throw new VideoGenerationFailure('invalid_video_options', 400, 'Choose an image, video or audio clip.');
      }
      if (--remaining[item.type] < 0) {
        throw new VideoGenerationFailure('invalid_video_options', 400, 'Too many references of this type for Muse Video 2.');
      }
      if (item.fileSize > available || available <= 0) throw referenceLimit();

      const source = item.type === 'image'
        ? await media.downloadImage(item.id, owner, signal)
        : await media.inspectVideoReferenceClip(item.id, owner, available, signal, true, limits.audioMimeTypes);
      if (!source.bytes?.length || source.bytes.length > available) throw referenceLimit();

      available -= source.bytes.length;
      resolved.push({
        mediaId: reference.mediaId,
        role: reference.role,
        bytes: source.bytes,
        mimeType: item.mimeType,
      });
    }
  } catch (error) {
    throwIfVideoAborted(signal);
    if (error instanceof AppError) {
      throw new VideoGenerationFailure('video_reference_unavailable', error.statusCode, 'The saved video reference is unavailable or unsupported.');
    }
    throw error;
  }

  return resolved;
}
