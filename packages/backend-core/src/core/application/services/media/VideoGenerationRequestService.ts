import { isIP } from 'node:net';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../infrastructure/di/types.js';
import type { MediaAppService } from './MediaAppService.js';
import type { GenerateVideoParams } from '../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import {
  FLUX_VIDEO_MODEL,
  normalizeVideoModel,
  validateVideoOptions,
  VideoGenerationFailure,
  isOmniVideoModel,
  OMNI_VIDEO_DEADLINE_MS,
  throwIfVideoAborted,
  type VideoGenerationOptions,
  type VideoGenerationContext,
} from '../../../domain/models/videos/VideoGenerationRequest.js';
import { wanVideoModels } from '../../../domain/models/videos/WanVideoModels.js';
import type {
  VideoReference,
  ResolvedVideoReference,
} from '../../../domain/models/videos/VideoGenerationRequest.js';
import { readFluxVideoReference } from './readFluxVideoReference.js';
import { readMetaVideoReferences } from './readMetaVideoReferences.js';
import { META_VIDEO_MODEL } from '../../../domain/models/videos/MetaVideoModels.js';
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

    throwIfVideoAborted(context.abortSignal);
    const references = await this.resolveReferences(normalized, options, context);
    throwIfVideoAborted(context.abortSignal);

    return {
      prompt,
      model: normalized,
      ...(options.operation !== undefined && { operation: options.operation }),
      ...(options.duration !== undefined && { duration: options.duration }),
      ...(options.audio !== undefined && { audio: options.audio }),
      ...(options.audioReferenceMode !== undefined && { audioReferenceMode: options.audioReferenceMode }),
      ...(options.renderMode !== undefined && { renderMode: options.renderMode }),
      aspectRatio: options.aspectRatio,
      resolution: options.resolution,
      references,
      ...context,
    };
  }

  private async resolveReferences(
    normalized: string, options: VideoGenerationOptions, context: VideoGenerationContext,
  ): Promise<ResolvedVideoReference[] | undefined> {
    if (!options.references?.length) return options.references ? [] : undefined;
    if (!context.userId) {
      throw new VideoGenerationFailure('video_reference_unavailable', 401, 'Authentication is required.');
    }
    if (normalized === META_VIDEO_MODEL) {
      return readMetaVideoReferences(this.media, options, context.userId, context.abortSignal);
    }

    const references: ResolvedVideoReference[] = [];
    const counts = {image: 0, audio: 0, video: 0};
    let total = 0;

    for (const reference of options.references) {
      throwIfVideoAborted(context.abortSignal);

      if (normalized === FLUX_VIDEO_MODEL) {
        const source = await readFluxVideoReference(this.media, reference, context.userId, total, context.abortSignal);
        total += source.bytes.length;
        references.push(source);
        continue;
      }

      if (wanVideoModels.has(normalized)) {
        const source = await this.readWanReference(reference, normalized, context, total, counts);
        if ('bytes' in source) total += source.bytes.length;
        references.push(source);
        continue;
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

    return references;
  }

  private async readWanReference(
    reference: VideoReference,
    model: string,
    context: VideoGenerationContext,
    inlineBytes: number,
    counts: {image: number; video: number; audio: number},
  ): Promise<ResolvedVideoReference> {
    try {
      const owner = context.userId!;
      const item = await this.media.getMedia(reference.mediaId, owner);
      const limits = wanVideoModels.get(model)!;
      if (item.type === 'image' || item.type === 'video' || item.type === 'audio') {
        const limit = {image:limits.maxImages, video:limits.maxVideos, audio:limits.maxAudio}[item.type];
        if (++counts[item.type] > limit)
          throw new VideoGenerationFailure('invalid_video_options', 400, 'Too many references of this media type for the selected model.');
      }
      if (item.type === 'image') {
        if (inlineBytes + item.fileSize > 20 * 1024 ** 2)
          throw new VideoGenerationFailure(
            'video_reference_limit',
            413,
            'Inline images exceed the 20 MiB request limit.',
          );
        const image = await this.readReference(reference.mediaId, context);
        if (inlineBytes + image.bytes.length > 20 * 1024 ** 2)
          throw new VideoGenerationFailure(
            'video_reference_limit',
            413,
            'Inline images exceed the 20 MiB request limit.',
          );
        return { ...reference, bytes: image.bytes, mimeType: image.mimeType };
      }
      if (reference.role !== 'reference' || !['audio', 'video'].includes(item.type)) {
        throw new VideoGenerationFailure(
          'invalid_video_options',
          400,
          'Use images for frames, or images, audio and video for references.',
        );
      }
      const url = URL.parse(item.signedUrl);
      if (
        !url ||
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        !url.hostname.includes('.') ||
        isIP(url.hostname) !== 0 ||
        /(?:^|\.)(?:localhost|local|internal)$/i.test(url.hostname)
      ) {
        throw new VideoGenerationFailure(
          'video_reference_unavailable',
          422,
          'Clip references require a public HTTPS media delivery URL.',
        );
      }
      const expiresAt = Date.parse(item.signedUrlExpiresAt);
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now())
        throw new VideoGenerationFailure(
          'video_reference_unavailable',
          422,
          'The clip delivery URL has expired.',
        );
      const maximumBytes =
        (item.type === 'audio'
          ? 15
          : limits.family === 'happywan'
            ? 200
            : 100) * 1_000_000;
      const { duration, video } = await this.media.inspectVideoReferenceClip(
        item.id,
        owner,
        maximumBytes,
        context.abortSignal,
      );
      if (video) {
        const { width, height, frameRate, codec, audioCodec } = video;
        const happy = limits.family === 'happywan';
        const unsupportedCodec =
          happy &&
          (!['hevc', 'h264'].includes(codec) ||
            (audioCodec &&
              !['aac', 'mp3'].includes(audioCodec) &&
              !(item.mimeType === 'video/quicktime' && audioCodec.startsWith('pcm_'))));
        if (
          !Number.isFinite(frameRate) ||
          frameRate < (happy ? 24 : 16) ||
          (happy && frameRate > 60) ||
          Math.min(width, height) < 240 ||
          Math.max(width, height) > 4096 ||
          Math.max(width, height) / Math.min(width, height) > 8 ||
          unsupportedCodec
        ) {
          throw new VideoGenerationFailure(
            'invalid_video_options',
            400,
            'The clip dimensions, frame rate or codec are unsupported for this video model.',
          );
        }
      }
      return { ...reference, mimeType: item.mimeType, duration, deliveryUrl: item.signedUrl };
    } catch (error) {
      throwIfVideoAborted(context.abortSignal);
      if (error instanceof AppError)
        throw new VideoGenerationFailure(
          'video_reference_unavailable',
          error.statusCode,
          error.message,
        );
      throw error;
    }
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
