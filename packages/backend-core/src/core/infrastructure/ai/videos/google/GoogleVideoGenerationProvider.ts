import { mediaStage } from '../../../../../shared/utils/diagnostics/MediaStages.js';
import type { GoogleGenAI, GenerateVideosOperation } from '@google/genai';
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
import { VertexVeoOutput } from './VertexVeoOutput.js';
import { createGoogleGenAiClient, googleGenAiConnection, type GoogleGenAiConnection } from '../../google/GoogleGenAiConnection.js';
import { boundedVideoJson, decodeOmniVideo, OMNI_JSON_LIMIT, omniOutputByteLimit } from './omni/OmniVideoProtocol.js';
import { downloadOmniVideo } from './omni/OmniVideoDelivery.js';
import { videoProviderRequest } from '../VideoProviderRequest.js';
import {
  normalizeVideoModel,
  OMNI_VIDEO_MODEL,
  VERTEX_OMNI_VIDEO_MODEL,
  isOmniVideoModel,
  validateVideoOptions,
  VideoGenerationFailure,
  throwIfVideoAborted,
} from '../../../../domain/models/videos/VideoGenerationRequest.js';

export class GoogleVideoGenerationProvider implements VideoGenerationProvider {
  private readonly omni: OmniVideoAdapter;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    readonly id: 'google' | 'vertex' = 'google',
  ) {
    this.omni = new OmniVideoAdapter(undefined, undefined, () =>
      this.configService.getOptionalNumber('objectStorage.maxGeneratedVideoBytes'),
    );
  }

  private vertexLocation(omni: boolean): string {
    const key = omni ? 'ai.videos.providers.vertex.omniLocation' : 'ai.videos.providers.vertex.veoLocation';
    return this.configService.getOptionalString(key)?.trim() || this.configService.getString('ai.vertex.location').trim();
  }

  private connection(omni: boolean): GoogleGenAiConnection {
    if (this.id === 'google') return { kind: 'developer', apiKey: this.configService.getString('ai.videos.providers.google.apiKey') };

    const connection = googleGenAiConnection(this.configService, 'vertex');
    if (connection.kind !== 'vertex') throw new Error('Vertex video requires a Cloud project.');

    return { ...connection, location: this.vertexLocation(omni) };
  }

  async generateVideo(params: GenerateVideoParams): Promise<Uint8Array> {
    const selectedModel = normalizeVideoModel(params.model ?? this.getModels()[0]?.id ?? '');
    validateVideoOptions(selectedModel, params);
    const omni = isOmniVideoModel(selectedModel);
    if ((omni || this.id === 'vertex') && !this.configService.getOptionalBoolean('ai.videos.providers.' + this.id + '.enabled')) {
      throw new VideoGenerationFailure('video_provider_disabled', 503, 'Google video generation is disabled.');
    }

    const model = this.getModels().find(candidate => candidate.id === selectedModel);
    if (!model) {
      throw new VideoGenerationFailure('video_model_unavailable', 400, 'The requested video model is unavailable.');
    }

    const connection = this.connection(omni);
    if (omni) {
      if (params.input_reference !== undefined) {
        throw new VideoGenerationFailure(
          'invalid_video_options',
          400,
          'Omni references must use saved GAIA media IDs.',
        );
      }
      return this.omni.generate(connection, { ...params, model: selectedModel });
    }
    const deadline = AbortSignal.timeout(600_000);
    const signal = params.abortSignal ? AbortSignal.any([params.abortSignal, deadline]) : deadline;
    throwIfVideoAborted(signal);
    try {
      return await this.generateVeo(connection, model.providerModel, params, signal);
    } catch (error) {
      throwIfVideoAborted(signal, true);
      throw error;
    }
  }

  private async generateVeo(
    connection: GoogleGenAiConnection,
    model: string,
    params: GenerateVideoParams,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const outputBucket = connection.kind === 'vertex' && this.configService.getOptionalString('ai.videos.providers.vertex.outputBucket')?.trim();
    const output = outputBucket ? new VertexVeoOutput(outputBucket) : undefined;
    const sizeLimit = connection.kind === 'vertex'
      ? omniOutputByteLimit(this.configService.getOptionalNumber('objectStorage.maxGeneratedVideoBytes'))
      : undefined;

    const ai = createGoogleGenAiClient(connection, {
      httpOptions: {
        timeout: 600_000,
        retryOptions: { attempts: 1 },
        // The SDK's Vertex operation polling does not forward config.abortSignal.
        fetch: async (input, init) => {
          const response = await fetch(input, {
            ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
          });
          if (sizeLimit === undefined) return response;

          const limit = response.ok ? Math.ceil(sizeLimit / 3) * 4 + OMNI_JSON_LIMIT : OMNI_JSON_LIMIT;

          return boundedVideoJson(response, limit);
        },
      },
    });

    const operation = await videoProviderRequest(
      () =>
        ai.models.generateVideos({
          model,
          source: { prompt: params.prompt },
          config: {
            personGeneration: 'allow_all',
            aspectRatio: '16:9',
            ...(connection.kind === 'vertex' ? { numberOfVideos: 1, outputGcsUri: output?.uri } : {}),
            abortSignal: signal,
          },
        }),
      signal,
      'creation',
    );

    return videoProviderRequest(
      () => this.completeVeo(ai, operation, connection, model, signal, output),
      signal,
      'completion',
    );
  }

  private async completeVeo(
    ai: GoogleGenAI,
    operation: GenerateVideosOperation,
    connection: GoogleGenAiConnection,
    model: string,
    signal: AbortSignal,
    output?: VertexVeoOutput,
  ): Promise<Uint8Array> {
    const originalName = operation.name;
    if (connection.kind === 'vertex') assertVertexOperationScope(connection, model, originalName);
    while (!operation.done) {
      await wait(10000, undefined, { signal }); // NOSONAR -- Poll the current operation sequentially with a cancellable wait.
      const pollRequest = {
        operation: operation,
        config: { abortSignal: signal },
      };
      operation = await ai.operations.getVideosOperation(pollRequest); // NOSONAR -- Each poll reads the preceding operation.
      if (connection.kind === 'vertex' && operation.name !== originalName) throw new Error('Unexpected Vertex video operation.');
    }

    if (operation.error || !operation.response?.generatedVideos?.length) {
      throw new Error('No videos generated');
    }

    const generatedVideo = operation.response.generatedVideos[0];
    throwIfVideoAborted(signal, true);
    const video = generatedVideo.video;
    if (connection.kind === 'vertex') {
      const limit = omniOutputByteLimit(this.configService.getOptionalNumber('objectStorage.maxGeneratedVideoBytes'));
      if (!video || (video.mimeType && video.mimeType !== 'video/mp4') || (video.uri && video.videoBytes)) throw new Error('Invalid Vertex video response.');
      if (video.uri && output) return mediaStage('video', 'download', () => output.read(video.uri!, limit, signal));
      if (video.videoBytes) return decodeOmniVideo(video.videoBytes, limit);

      throw new Error('Missing Vertex video output.');
    }
    if (!video?.uri) throw new Error('Missing video download.');

    try {
      return await mediaStage('video', 'download', () => downloadOmniVideo(video.uri!, connection.apiKey, signal, fetch, Number.MAX_SAFE_INTEGER));
    } catch {
      throwIfVideoAborted(signal, true);
      throw new Error('The generated video could not be downloaded.');
    }
  }

  getModels(): VideoGenerationModelInfo[] {
    if (this.id === 'vertex' && !this.configService.getOptionalBoolean('ai.videos.providers.vertex.enabled')) return [];

    const vertex = this.id === 'vertex';
    const veo = vertex ? 'veo-3.1-generate-001' : 'veo-3.0-generate-preview';
    const omni = vertex ? VERTEX_OMNI_VIDEO_MODEL : OMNI_VIDEO_MODEL;
    const models: VideoGenerationModelInfo[] = [
      {
        id: this.id + '/' + veo,
        providerModel: veo,
        displayName: vertex ? 'Veo 3.1 (Vertex AI)' : 'Veo 3.0 Generate Preview (Google)',
        provider: vertex ? 'Vertex AI' : 'Google',
        type: 'video',
      },
      {
        id: omni,
        providerModel: omni.split('/')[1],
        displayName: vertex ? 'Gemini Omni 1.2 Flash (Vertex AI)' : 'Gemini Omni 1.1 Flash (Google)',
        provider: vertex ? 'Vertex AI' : 'Google',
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

    if (vertex) {
      return models.filter(model => {
        const isOmni = isOmniVideoModel(model.id);
        return this.vertexLocation(isOmni) === (isOmni ? 'global' : 'us-central1');
      });
    }
    return models.filter(
      (model) =>
        model.id !== OMNI_VIDEO_MODEL ||
        (this.configService.getOptionalBoolean('ai.videos.providers.google.enabled') ?? false),
    );
  }
}

function assertVertexOperationScope(
  connection: Extract<GoogleGenAiConnection, { kind: 'vertex' }>,
  model: string,
  name: string | undefined,
): void {
  const parent = 'projects/' + connection.project + '/locations/' + connection.location + '/publishers/google/models/' + model + '/operations/';
  if (!name?.startsWith(parent) || !/^[a-zA-Z0-9_-]+$/.test(name.slice(parent.length))) {
    throw new Error('Unexpected Vertex video operation scope.');
  }
}
