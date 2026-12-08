import { inject, injectable } from 'inversify';
import CoreTypes from '../../../infrastructure/di/types.js';
import type { MediaAppService } from './MediaAppService.js';
import type { GenerateVideoParams } from '../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import {
  normalizeVideoModel,
  validateVideoOptions,
  VideoGenerationFailure,
  isOmniVideoModel,
  OMNI_VIDEO_DEADLINE_MS,
  throwIfVideoAborted,
  type VideoGenerationOptions,
  type VideoGenerationContext,
} from '../../../domain/models/videos/VideoGenerationRequest.js';
import { AppError } from '../../../../shared/types/errorTypes.js';

@injectable()
export class VideoGenerationRequestService {
  constructor(@inject(CoreTypes.MediaAppService) private readonly media: MediaAppService) {}

  async prepare(
    prompt: string,
    model: string,
    options: VideoGenerationOptions,
    context: VideoGenerationContext,
  ): Promise<GenerateVideoParams> {
    const normalized = normalizeVideoModel(model);
    validateVideoOptions(normalized, options);

    if (isOmniVideoModel(normalized)) {
      const deadline = AbortSignal.timeout(OMNI_VIDEO_DEADLINE_MS);
      context = {
        ...context,
        abortSignal: context.abortSignal
          ? AbortSignal.any([context.abortSignal, deadline])
          : deadline,
      };
    }

    const references: NonNullable<GenerateVideoParams['references']> = [];
    throwIfVideoAborted(context.abortSignal);
    let total = 0;

    for (const reference of options.references ?? []) {
      throwIfVideoAborted(context.abortSignal);

      if (!context.userId) {
        throw new VideoGenerationFailure(
          'video_reference_unavailable',
          401,
          'Authentication is required.',
        );
      }

      const source = await this.readReference(reference.mediaId, context); // NOSONAR -- Resolve originals sequentially to enforce the cumulative byte budget before the next read.

      total += source.bytes.length;

      if (total > 20 * 1024 * 1024) {
        throw new VideoGenerationFailure(
          'video_reference_limit',
          413,
          'Video references exceed the 20 MiB limit.',
        );
      }

      references.push({ ...reference, bytes: source.bytes, mimeType: source.mimeType });
    }

    return {
      prompt,
      model: normalized,
      aspectRatio: options.aspectRatio,
      resolution: options.resolution,
      ...(options.duration !== undefined && { duration: options.duration }),
      references: options.references === undefined ? undefined : references,
      ...context,
    };
  }

  private async readReference(mediaId: string, context: VideoGenerationContext) {
    try {
      return await this.media.downloadImage(mediaId, context.userId!, context.abortSignal);
    } catch (error) {
      throwIfVideoAborted(context.abortSignal);

      if (error instanceof AppError) {
        throw new VideoGenerationFailure(
          'video_reference_unavailable',
          error.statusCode,
          'The saved image reference is unavailable.',
        );
      }

      throw error;
    }
  }
}
