import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import { DEFAULT_AUDIO_UPLOAD_BYTES, UPLOAD_PART_BYTES, videoUploadLimit } from '../../../../domain/models/media/VideoUpload.js';
import {
  META_VIDEO_ASPECT_RATIOS,
  META_VIDEO_DURATION,
  META_VIDEO_MAX_REFERENCES,
  META_VIDEO_MODEL,
  META_VIDEO_PROVIDER_MODEL,
  META_VIDEO_REFERENCE_LIMITS,
  META_VIDEO_RESOLUTION,
} from '../../../../domain/models/videos/MetaVideoModels.js';
import type { VideoGenerationModelInfo } from '../../../../domain/models/videos/VideoGenerationModelInfo.js';
import { throwIfVideoAborted, validateVideoOptions, VideoGenerationFailure } from '../../../../domain/models/videos/VideoGenerationRequest.js';
import type { GenerateVideoParams, VideoGenerationProvider } from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import CoreTypes from '../../../di/types.js';
import { MetaVideoApi } from './MetaVideoApi.js';
import { createMetaVideoRequest } from './MetaVideoRequest.js';

const configPath = 'ai.videos.providers.meta';

@injectable()
export class MetaVideoGenerationProvider implements VideoGenerationProvider {
  readonly id = 'meta';

  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  private get apiKey() {
    if (!this.config.getOptionalBoolean(configPath + '.enabled')) return undefined;
    return this.config.getOptionalString(configPath + '.apiKey')?.trim();
  }

  getModels(): VideoGenerationModelInfo[] {
    if (!this.apiKey) return [];

    const maxVideo = videoUploadLimit(this.config.getOptionalNumber('objectStorage.maxVideoUploadBytes'));
    const maxAudio = this.config.getOptionalNumber('objectStorage.maxAudioUploadBytes') ?? DEFAULT_AUDIO_UPLOAD_BYTES;

    return [{
      id: META_VIDEO_MODEL,
      provider: 'Meta',
      providerModel: META_VIDEO_PROVIDER_MODEL,
      displayName: 'Muse Video 2',
      type: 'video',
      capabilities: {
        textToVideo: true,
        imageToVideo: true,
        referenceImages: true,
        firstLastFrames: false,
        videoEditing: true,
        videoExtension: true,
        extensionUsesFirstVideo: true,
        aspectRatios: [...META_VIDEO_ASPECT_RATIOS],
        resolutions: [META_VIDEO_RESOLUTION],
        durationControl: true,
        durationSeconds: { textToVideo: META_VIDEO_DURATION, imageToVideo: META_VIDEO_DURATION },
        audioAlwaysOn: true,
        audioReferenceModes: ['reference', 'voice', 'soundtrack'],
        referenceTagStyle: 'indexed',
        maxReferences: META_VIDEO_MAX_REFERENCES,
        referenceLimits: META_VIDEO_REFERENCE_LIMITS,
        maxVideoUploadBytes: Math.min(maxVideo, META_VIDEO_REFERENCE_LIMITS.maxTotalBytes),
        maxAudioUploadBytes: Math.min(maxAudio, META_VIDEO_REFERENCE_LIMITS.maxAudioBytes),
        uploadPartBytes: UPLOAD_PART_BYTES,
      },
    }];
  }

  async generateVideo(input: GenerateVideoParams): Promise<Uint8Array> {
    const key = this.apiKey;
    if (!key || (input.model !== undefined && input.model !== META_VIDEO_MODEL)) {
      throw new VideoGenerationFailure('video_model_unavailable', 503, 'Muse Video 2 is unavailable.');
    }

    validateVideoOptions(META_VIDEO_MODEL, input);

    const deadline = AbortSignal.timeout(10 * 60_000);
    const signal = input.abortSignal ? AbortSignal.any([deadline, input.abortSignal]) : deadline;
    throwIfVideoAborted(signal);

    const url = this.config.getOptionalString(configPath + '.apiUrl') ?? 'https://api.meta.ai/v1';
    const api = new MetaVideoApi(url, key);
    const payload = await createMetaVideoRequest(input, signal);

    return api.generate(payload, signal);
  }
}
