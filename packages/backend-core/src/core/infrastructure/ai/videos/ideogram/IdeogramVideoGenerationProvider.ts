import { mediaStage } from '../../../../../shared/utils/diagnostics/MediaStages.js';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import { ideogramVideoModels } from '../../../../domain/models/videos/IdeogramVideoModels.js';
import { inlineReferenceBytes, validateVideoOptions, VideoGenerationFailure } from '../../../../domain/models/videos/VideoGenerationRequest.js';
import type { GenerateVideoParams, VideoGenerationProvider } from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import type { RemoteMediaFetcher } from '../../../../domain/ports/services/media/RemoteMediaFetcher.js';
import CoreTypes from '../../../di/types.js';
import { addIdeogramFile, ideogramConnection, IdeogramApi, IdeogramError, ideogramForm, mediaUrls } from '../../ideogram/IdeogramApi.js';
import { videoProviderRequest } from '../VideoProviderRequest.js';

const defaultModel = 'ideogram/seedance-2-5';

function prepareRequest(model: string, input: GenerateVideoParams, duration: number) {
  const key = model.slice('ideogram/'.length);
  const references = input.references ?? [];
  const guide = references.filter(ref => ref.role === 'reference');
  const frames = [
    ...references.filter(ref => ref.role === 'firstFrame'),
    ...references.filter(ref => ref.role === 'lastFrame'),
  ];
  const route = key === 'kling-4' ? key : key + (guide.length ? '-reference-to-video' : frames.length ? '-image-to-video' : '-text-to-video');
  const ratio = input.aspectRatio === 'adaptive' ? 'auto' : input.aspectRatio?.replace(':', 'x');
  const resolution = key === 'minimax-h3' ? input.resolution?.toUpperCase() : input.resolution;
  const fields = {
    prompt: input.prompt, duration: input.duration ?? duration,
    ...(ratio && !frames.length && { aspect_ratio: ratio }),
    ...(resolution && { resolution }),
    ...(input.audio !== undefined && { generate_audio: input.audio }),
  };
  const path = '/video/generate/' + route;
  if (key !== 'kling-4' && !references.length) return { path, payload: fields };

  const form = ideogramForm(fields);
  function add(field: string, ref: NonNullable<GenerateVideoParams['references']>[number]) {
    const bytes = inlineReferenceBytes(ref);
    addIdeogramFile(form, field, { data: Buffer.from(bytes), mimeType: ref.mimeType });
  }
  frames.forEach((ref, index) => add(key === 'kling-4' ? 'frames' : index === 0 ? 'image' : 'end_image', ref));
  guide.forEach(ref => add('reference_images', ref));
  return { path, payload: form };
}

@injectable()
export class IdeogramVideoGenerationProvider implements VideoGenerationProvider {
  readonly id = 'ideogram';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly media: RemoteMediaFetcher,
  ) {}

  getModels() {
    if (!ideogramConnection(this.config, 'videos')) return [];
    return Array.from(ideogramVideoModels, ([id, profile]) => ({
      id, provider: 'Ideogram', providerModel: id.slice('ideogram/'.length), displayName: profile.name, type: 'video' as const,
      capabilities: {
        textToVideo: true, imageToVideo: true, firstLastFrames: true, referenceImages: profile.references,
        aspectRatios: profile.ratios, resolutions: profile.resolutions, maxReferences: profile.references ? 4 : 2,
        videoEditing: false, videoExtension: false, durationControl: true, outputAudio: profile.audio,
        durationSeconds: { textToVideo: profile.duration, imageToVideo: profile.duration },
      },
    }));
  }

  async generateVideo(input: GenerateVideoParams): Promise<Uint8Array> {
    const model = input.model ?? defaultModel;
    const profile = ideogramVideoModels.get(model);
    const api = ideogramConnection(this.config, 'videos');
    if (!api || !profile) throw new VideoGenerationFailure('video_model_unavailable', 503, 'This Ideogram video model is unavailable.');
    validateVideoOptions(model, input);
    if (!input.prompt.trim() || input.input_reference !== undefined) {
      throw new VideoGenerationFailure('invalid_video_options', 400, 'Provide a prompt and use saved image references with Ideogram.');
    }
    const deadline = AbortSignal.timeout(600_000);
    const signal = input.abortSignal ? AbortSignal.any([deadline, input.abortSignal]) : deadline;
    const { path, payload } = prepareRequest(model, input, profile.duration.default);

    const id = await videoProviderRequest(async () => {
      try {
        const result = IdeogramApi.responseObject(await api.request(path, signal, payload));
        if (typeof result.generation_id !== 'string' || !result.generation_id) {
          throw new Error('Ideogram did not return a generation ID.');
        }
        return result.generation_id;
      } catch (error) {
        if (error instanceof IdeogramError && error.status === 402) {
          throw new VideoGenerationFailure('video_provider_rejected', 402, error.message);
        }
        throw error;
      }
    }, signal, 'creation');

    return videoProviderRequest(async () => {
      const [url] = mediaUrls(await api.waitForVideo(id, signal), 1);
      const { buffer } = await mediaStage('video', 'download', () => this.media.fetch(url, {
        defaultMimeType: 'video/mp4', maximumBytes: 128 * 1024 ** 2, timeoutMs: 60_000, abortSignal: signal,
      }));
      if (buffer.length < 12 || buffer.toString('ascii', 4, 8) !== 'ftyp') {
        throw new Error('Ideogram returned an invalid MP4.');
      }
      signal.throwIfAborted();
      return buffer;
    }, signal, 'completion');
  }
}
