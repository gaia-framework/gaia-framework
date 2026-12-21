import { mediaStage } from '../../../../../shared/utils/diagnostics/MediaStages.js';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import {
  SAND_MAGI_VIDEO_ASPECT_RATIOS,
  SAND_MAGI_VIDEO_DURATION,
  SAND_MAGI_VIDEO_MAX_REFERENCES,
  SAND_MAGI_VIDEO_MODEL,
  SAND_MAGI_VIDEO_RESOLUTION,
} from '../../../../domain/models/videos/SandVideoModel.js';
import {
  inlineReferenceBytes,
  throwIfVideoAborted,
  validateVideoOptions,
  VideoGenerationFailure,
} from '../../../../domain/models/videos/VideoGenerationRequest.js';
import type { GenerateVideoParams, VideoGenerationProvider } from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import type { RemoteMediaFetcher } from '../../../../domain/ports/services/media/RemoteMediaFetcher.js';
import CoreTypes from '../../../di/types.js';
import { videoProviderRequest } from '../VideoProviderRequest.js';
import { SandApiError, SandVideoApi } from './SandVideoApi.js';

const configPath = 'ai.videos.providers.sand-ai';
const imageExtensions: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

function uploadedImage(reference: NonNullable<GenerateVideoParams['references']>[number]) {
  const extension = imageExtensions[reference.mimeType];
  if (!extension) throw new VideoGenerationFailure('invalid_video_options', 422, 'Sand AI requires a supported image reference.');
  const bytes = inlineReferenceBytes(reference);
  return { body: new Blob([Uint8Array.from(bytes)], { type: reference.mimeType }), filename: 'reference.' + extension };
}

function insufficientCredit(error: unknown): never {
  if (error instanceof SandApiError && error.code === 'insufficient_credits') {
    throw new VideoGenerationFailure('video_provider_rejected', 402, 'The Sand AI account has insufficient credits.');
  }
  throw error;
}

@injectable()
export class SandVideoGenerationProvider implements VideoGenerationProvider {
  readonly id = 'sand-ai';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly media: RemoteMediaFetcher,
  ) {}

  getModels() {
    if (!this.enabledKey()) return [];
    return [{
      id: SAND_MAGI_VIDEO_MODEL, provider: 'Sand AI', providerModel: 'magi-2', displayName: 'MAGI-2', type: 'video' as const,
      capabilities: {
        textToVideo: true, imageToVideo: true, referenceImages: true, firstLastFrames: false,
        aspectRatios: [...SAND_MAGI_VIDEO_ASPECT_RATIOS], resolutions: [SAND_MAGI_VIDEO_RESOLUTION],
        maxReferences: SAND_MAGI_VIDEO_MAX_REFERENCES, videoEditing: false, videoExtension: false,
        durationControl: true, outputAudio: true,
        durationSeconds: { textToVideo: SAND_MAGI_VIDEO_DURATION, imageToVideo: SAND_MAGI_VIDEO_DURATION },
      },
    }];
  }

  async generateVideo(input: GenerateVideoParams): Promise<Uint8Array> {
    const model = input.model ?? SAND_MAGI_VIDEO_MODEL;
    const key = this.enabledKey();
    if (!key || model !== SAND_MAGI_VIDEO_MODEL) {
      throw new VideoGenerationFailure('video_model_unavailable', 503, 'This Sand AI video model is unavailable.');
    }
    validateVideoOptions(model, input);
    if (!input.prompt.trim() || [...input.prompt].length > 15_000 || input.input_reference !== undefined) {
      throw new VideoGenerationFailure('invalid_video_options', 400, 'Provide a prompt of up to 15,000 characters and use saved image references with Sand AI.');
    }
    const deadline = AbortSignal.timeout(600_000);
    const signal = input.abortSignal ? AbortSignal.any([deadline, input.abortSignal]) : deadline;
    const api = new SandVideoApi(this.config.getOptionalString(configPath + '.apiUrl') ?? 'https://api.sand.ai', key);

    throwIfVideoAborted(signal);
    const parts: Array<{ type: 'text'; text: string } | { type: 'reference_image'; image: { assetId: string } }> = [
      { type: 'text', text: input.prompt },
    ];
    const images = (input.references ?? []).map(uploadedImage);
    for (const image of images) {
      try {
        const assetId = await api.uploadImage(image.body, image.filename, signal); // NOSONAR -- Keep order and avoid bursting the asset upload quota.
        parts.push({ type: 'reference_image', image: { assetId } });
      } catch (error) {
        throwIfVideoAborted(signal);
        if (error instanceof SandApiError && error.status < 500) {
          throw new VideoGenerationFailure('video_provider_rejected', error.status, 'Sand AI rejected an image reference upload.');
        }
        throw new VideoGenerationFailure('video_provider_failed', 502, 'A reference image could not be uploaded. Video generation did not start.');
      }
    }
    const id = await videoProviderRequest(() => api.createGeneration({
      model: 'magi-2', parts,
      duration: input.duration ?? SAND_MAGI_VIDEO_DURATION.default,
      aspectRatio: input.aspectRatio ?? '16:9',
      resolution: SAND_MAGI_VIDEO_RESOLUTION,
      ...(input.audio !== undefined && { generateAudio: input.audio }),
    }, signal).catch(insufficientCredit), signal, 'creation');

    const generation = await videoProviderRequest(() => api.waitForGeneration(id, signal), signal, 'completion');
    if (generation.status === 'canceled') {
      throw new VideoGenerationFailure('video_cancelled', 499, 'Sand AI canceled the video generation.');
    }
    if (generation.status === 'failed' && generation.error?.code === 'insufficient_credits') {
      throw new VideoGenerationFailure('video_provider_rejected', 402, 'The Sand AI account has insufficient credits.');
    }
    const url = generation.output?.videoUrl;
    if (generation.status !== 'succeeded' || !url) {
      throw new VideoGenerationFailure('video_provider_failed', 502, 'Sand AI did not produce an available video.');
    }
    return videoProviderRequest(async () => {
      const { buffer } = await mediaStage('video', 'download', () => this.media.fetch(url, {
        defaultMimeType: 'video/mp4', maximumBytes: 128 * 1024 ** 2, timeoutMs: 60_000, abortSignal: signal,
      }));
      if (buffer.length < 12 || buffer.toString('ascii', 4, 8) !== 'ftyp') {
        throw new Error('Sand AI returned an invalid MP4.');
      }
      signal.throwIfAborted();
      return buffer;
    }, signal, 'completion');
  }

  private enabledKey() {
    if (!this.config.getOptionalBoolean(configPath + '.enabled')) return;
    return this.config.getOptionalString(configPath + '.apiKey')?.trim();
  }
}
