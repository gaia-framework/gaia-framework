import type { MediaAppService } from './MediaAppService.js';
import { throwIfVideoAborted, VideoGenerationFailure, type VideoReference } from '../../../domain/models/videos/VideoGenerationRequest.js';
import { AppError } from '../../../../shared/types/errorTypes.js';

const inlineBudget = 64 * 1024 ** 2;

export async function readFluxVideoReference(
  media: MediaAppService, reference: VideoReference, userId: string, bytesUsed: number, signal?: AbortSignal,
) {
  try {
    const item = await media.getMedia(reference.mediaId, userId);
    if (item.type !== 'image' && (reference.role !== 'reference' || !['video', 'audio'].includes(item.type))) {
      throw new VideoGenerationFailure('invalid_video_options', 400, 'Use an image for the start frame or select an image, video, or audio reference.');
    }

    const maximumBytes = Math.min((item.type === 'video' ? 50 : 20) * 1_000_000, inlineBudget - bytesUsed);
    if (item.fileSize > maximumBytes || maximumBytes <= 0) throw referenceSizeFailure();

    const source = item.type === 'image'
      ? await media.downloadImage(item.id, userId, signal)
      : await media.inspectVideoReferenceClip(item.id, userId, maximumBytes, signal, true);
    if (!source.bytes?.length || source.bytes.length > maximumBytes) throw referenceSizeFailure();

    return { ...reference, bytes: source.bytes, mimeType: item.mimeType };
  } catch (error) {
    throwIfVideoAborted(signal);
    if (error instanceof AppError) {
      throw new VideoGenerationFailure('video_reference_unavailable', error.statusCode, error.message);
    }
    throw error;
  }
}

function referenceSizeFailure() {
  return new VideoGenerationFailure('video_reference_limit', 413, 'FLUX accepts up to 20 MB per image or audio file, 50 MB per video, and 64 MiB across all references.');
}
