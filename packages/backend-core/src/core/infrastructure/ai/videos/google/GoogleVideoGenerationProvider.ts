import { GoogleGenAI, type GenerateVideosOperation } from '@google/genai';
import {
  GenerateVideoParams,
  VideoGenerationProvider,
} from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import { VideoGenerationModelInfo } from '../../../../domain/models/videos/VideoGenerationModelInfo.js';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../di/types.js';
import { inject } from 'inversify';
import { setTimeout as wait } from 'node:timers/promises';
import { OmniVideoAdapter } from './omni/OmniVideoAdapter.js';
import { videoProviderRequest } from '../VideoProviderRequest.js';
import {
  normalizeVideoModel,
  OMNI_VIDEO_MODEL,
  validateVideoOptions,
  VideoGenerationFailure,
  throwIfVideoAborted,
} from '../../../../domain/models/videos/VideoGenerationRequest.js';

export class GoogleVideoGenerationProvider implements VideoGenerationProvider {
  private readonly omni: OmniVideoAdapter;
  readonly id = 'google';

  constructor(@inject(CoreTypes.ConfigService) private readonly configService: ConfigService) {
    this.omni = new OmniVideoAdapter(undefined, undefined, () =>
      this.configService.getOptionalNumber('objectStorage.maxInputMediaBytes'),
    );
  }

  async generateVideo(params: GenerateVideoParams): Promise<Uint8Array> {
    const selectedModel = normalizeVideoModel(params.model ?? 'google/veo-3.0-generate-preview');
    validateVideoOptions(selectedModel, params);
    const apiKey = this.configService.getString('ai.videos.providers.google.apiKey');
    if (selectedModel === OMNI_VIDEO_MODEL) {
      if (!this.configService.getOptionalBoolean('ai.videos.providers.google.enabled')) {
        throw new VideoGenerationFailure(
          'video_provider_disabled',
          503,
          'Google video generation is disabled.',
        );
      }

      if (params.input_reference !== undefined) {
        throw new VideoGenerationFailure(
          'invalid_video_options',
          400,
          'Omni references must use saved GAIA media IDs.',
        );
      }
      return this.omni.generate(apiKey, { ...params, model: selectedModel });
    }
    const deadline = AbortSignal.timeout(600_000);
    const signal = params.abortSignal ? AbortSignal.any([params.abortSignal, deadline]) : deadline;
    throwIfVideoAborted(signal);
    try {
      return await this.generateVeo(apiKey, selectedModel, params, signal);
    } catch (error) {
      throwIfVideoAborted(signal, true);
      throw error;
    }
  }

  private async generateVeo(
    apiKey: string,
    selectedModel: string,
    params: GenerateVideoParams,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { timeout: 600_000, retryOptions: { attempts: 1 } },
    });
    const availableModels = this.getModels();
    let modelToUse = 'veo-3.0-generate-preview';

    const modelInfo = availableModels.find((m) => m.id === selectedModel);
    if (!modelInfo) {
      throw new Error(`Model ${params.model} is not supported`);
    }

    if (params.model && availableModels.some((m) => m.id === params.model)) {
      modelToUse = modelInfo.providerModel;
    }

    const operation = await videoProviderRequest(
      () =>
        ai.models.generateVideos({
          model: modelToUse,
          prompt: params.prompt,
          config: {
            personGeneration: 'allow_all',
            aspectRatio: '16:9',
            abortSignal: signal,
          },
        }),
      signal,
      'creation',
    );

    return videoProviderRequest(
      () => this.completeVeo(ai, operation, apiKey, signal),
      signal,
      'completion',
    );
  }

  private async completeVeo(
    ai: GoogleGenAI,
    operation: GenerateVideosOperation,
    apiKey: string,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    while (!operation.done) {
      await wait(10000, undefined, { signal }); // NOSONAR -- Poll the current operation sequentially with a cancellable wait.
      const pollRequest = {
        operation: operation,
        config: { abortSignal: signal },
      };
      operation = await ai.operations.getVideosOperation(pollRequest); // NOSONAR -- Each poll reads the preceding operation.
    }

    if (!operation.response?.generatedVideos?.length) {
      throw new Error('No videos generated');
    }

    const generatedVideo = operation.response.generatedVideos[0];
    throwIfVideoAborted(signal, true);
    const resp = await fetch(`${generatedVideo.video?.uri}&key=${apiKey}`, { signal });

    if (!resp.ok || !resp.body) {
      await resp.body?.cancel().catch(() => undefined);
      throw new Error('The generated video could not be downloaded.');
    }

    const buffer = new Uint8Array(await resp.arrayBuffer());
    throwIfVideoAborted(signal, true);
    return buffer;
  }

  getModels(): VideoGenerationModelInfo[] {
    const models: VideoGenerationModelInfo[] = [
      {
        id: 'google/veo-3.0-generate-preview',
        providerModel: 'veo-3.0-generate-preview',
        displayName: 'Veo 3.0 Generate Preview (Google)',
        provider: 'Google',
        type: 'video',
      },
      {
        id: OMNI_VIDEO_MODEL,
        providerModel: 'gemini-omni-1.1-flash',
        displayName: 'Gemini Omni 1.1 Flash (Google)',
        provider: 'Google',
        type: 'video',
        capabilities: {
          textToVideo: true,
          imageToVideo: true,
          referenceImages: true,
          firstLastFrames: true,
          aspectRatios: ['16:9', '9:16'],
          resolutions: ['360p', '720p', '1080p', '4k'],
          maxReferences: 4,
          videoEditing: false,
          videoExtension: false,
          durationControl: false,
        },
      },
    ];

    return models.filter(
      (model) =>
        model.id !== OMNI_VIDEO_MODEL ||
        (this.configService.getOptionalBoolean('ai.videos.providers.google.enabled') ?? false),
    );
  }
}
