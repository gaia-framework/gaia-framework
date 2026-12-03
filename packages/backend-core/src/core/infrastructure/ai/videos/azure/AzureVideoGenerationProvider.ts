import { inject } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { VideoGenerationModelInfo } from '../../../../domain/models/videos/VideoGenerationModelInfo.js';
import {
  GenerateVideoParams,
  VideoGenerationProvider,
} from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import CoreTypes from '../../../di/types.js';
import { setTimeout as wait } from 'node:timers/promises';
import { throwIfVideoAborted } from '../../../../domain/models/videos/VideoGenerationRequest.js';
import { videoCreationFailure, videoProviderRequest } from '../VideoProviderRequest.js';

export interface GenerateAzureVideoParams extends GenerateVideoParams {
  height?: number;
  width?: number;
  n_seconds?: number; // 5, 8, 10, 15, 20
  n_variants?: number; // 1, 2
}

type JobStatus =
  | 'queued'
  | 'preprocessing'
  | 'running'
  | 'processing'
  | 'succeeded'
  | 'failed'
  | 'cancelled';
type NewJobStatus = 'queued' | 'in_progress' | 'completed' | 'failed' | 'cancelled';

export class AzureVideoGenerationProvider implements VideoGenerationProvider {
  private readonly apiVersion = 'preview';
  readonly id = 'azure';

  constructor(@inject(CoreTypes.ConfigService) private readonly configService: ConfigService) {}

  async generateVideo(params: GenerateAzureVideoParams): Promise<Uint8Array> {
    const deadline = AbortSignal.timeout(600_000);
    const signal = params.abortSignal ? AbortSignal.any([params.abortSignal, deadline]) : deadline;
    throwIfVideoAborted(signal);
    try {
      return await this.generate(params, signal);
    } catch (error) {
      throwIfVideoAborted(signal, true);
      throw error;
    }
  }

  private async generate(
    params: GenerateAzureVideoParams,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const {
      prompt,
      model = 'azure/sora-2',
      height = 720,
      width = 1280,
      n_seconds = 8,
      n_variants = 1,
    } = params;

    const availableModels = this.getModels();
    const modelInfo = availableModels.find((m) => m.id === model);
    if (!modelInfo) {
      throw new Error(`Model ${model} is not supported`);
    }

    switch (modelInfo.providerModel) {
      case 'sora-2':
        return this.generateSora2Video({ prompt, height, width, n_seconds }, signal);
      case 'sora':
        return this.generateLegacySoraVideo(
          { prompt, height, width, n_seconds, n_variants },
          signal,
        );
      default:
        throw new Error(`Unknown provider model: ${modelInfo.providerModel}`);
    }
  }

  private async generateSora2Video(
    params: GenerateAzureVideoParams,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const endpoint = this.configService.getString('ai.videos.providers.azure.endpoint');
    const apiKey = this.configService.getString('ai.videos.providers.azure.apiKey');
    const createResponse = await videoProviderRequest(
      () =>
        fetch(`${endpoint}/openai/v1/videos`, {
          method: 'POST',
          signal,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            prompt: params.prompt,
            model: 'sora-2',
            size: `${params.width}x${params.height}`,
            seconds: params.n_seconds?.toString() ?? '8',
          }),
        }),
      signal,
      'creation',
    );

    if (!createResponse.ok) {
      await createResponse.body?.cancel().catch(() => undefined);
      throw videoCreationFailure(createResponse.status);
    }

    return videoProviderRequest(
      async () => {
        const job: any = await createResponse.json();
        return this.pollVideoJobUntilDone(job.id, signal);
      },
      signal,
      'completion',
    );
  }

  private async generateLegacySoraVideo(
    params: GenerateAzureVideoParams,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const endpoint = this.configService.getString('ai.videos.providers.azure.endpoint');
    const apiKey = this.configService.getString('ai.videos.providers.azure.apiKey');
    const createResponse = await videoProviderRequest(
      () =>
        fetch(`${endpoint}/openai/v1/video/generations/jobs?api-version=${this.apiVersion}`, {
          method: 'POST',
          signal,
          headers: {
            'Content-Type': 'application/json',
            'api-key': apiKey,
          },
          body: JSON.stringify({
            prompt: params.prompt,
            model: 'sora',
            height: params.height,
            width: params.width,
            n_seconds: params.n_seconds,
            n_variants: params.n_variants,
          }),
        }),
      signal,
      'creation',
    );

    if (!createResponse.ok) {
      await createResponse.body?.cancel().catch(() => undefined);
      throw videoCreationFailure(createResponse.status);
    }

    return videoProviderRequest(
      async () => {
        const job: any = await createResponse.json();
        return this.pollLegacyVideoJobUntilDone(job.id, signal);
      },
      signal,
      'completion',
    );
  }

  async pollVideoJobUntilDone(
    jobId: string,
    signal: AbortSignal = AbortSignal.timeout(600_000),
  ): Promise<Uint8Array> {
    return videoProviderRequest(() => this.pollVideoJob(jobId, signal), signal, 'completion');
  }

  private async pollVideoJob(jobId: string, signal: AbortSignal): Promise<Uint8Array> {
    const endpoint = this.configService.getString('ai.videos.providers.azure.endpoint');
    const apiKey = this.configService.getString('ai.videos.providers.azure.apiKey');
    const statusUrl = `${endpoint}/openai/v1/videos/${jobId}`;
    const pollInterval = 15000; // 15 seconds

    while (true) {
      throwIfVideoAborted(signal, true);
      const statusResponse = await fetch(statusUrl, {
        // NOSONAR -- Poll the accepted job sequentially with a cancellable wait.
        method: 'GET',
        signal,
        headers: {
          'api-key': apiKey,
        },
      });

      if (!statusResponse.ok) {
        await statusResponse.body?.cancel().catch(() => undefined);
        throw new Error(`Failed to get job status: ${statusResponse.statusText}`);
      }

      const statusJson: any = await statusResponse.json(); // NOSONAR -- Poll the accepted job sequentially with a cancellable wait.
      const status: NewJobStatus | undefined = statusJson.status;

      if (status === 'completed') {
        // Download the video binary
        const videoUrl = `${endpoint}/openai/v1/videos/${jobId}/content`;
        const videoResponse = await fetch(videoUrl, {
          // NOSONAR -- Poll the accepted job sequentially with a cancellable wait.
          method: 'GET',
          signal,
          headers: {
            'api-key': apiKey,
          },
        });

        if (!videoResponse.ok) {
          await videoResponse.body?.cancel().catch(() => undefined);
          throw new Error(`Failed to fetch generated video: ${videoResponse.statusText}`);
        }

        const bytes = new Uint8Array(await videoResponse.arrayBuffer()); // NOSONAR -- Poll the accepted job sequentially with a cancellable wait.
        throwIfVideoAborted(signal, true);
        return bytes;
      }

      if (status === 'failed') {
        throw new Error(`Video generation job failed. Status: ${status}`);
      }

      if (status === 'cancelled') {
        throw new Error(`Video generation job was cancelled.`);
      }

      // For queued or in_progress, wait and poll again
      await wait(pollInterval, undefined, { signal }); // NOSONAR -- Poll the accepted job sequentially with a cancellable wait.
    }
  }

  async pollLegacyVideoJobUntilDone(
    jobId: string,
    signal: AbortSignal = AbortSignal.timeout(600_000),
  ): Promise<Uint8Array> {
    return videoProviderRequest(() => this.pollLegacyVideoJob(jobId, signal), signal, 'completion');
  }

  private async pollLegacyVideoJob(jobId: string, signal: AbortSignal): Promise<Uint8Array> {
    const endpoint = this.configService.getString('ai.videos.providers.azure.endpoint');
    const apiKey = this.configService.getString('ai.videos.providers.azure.apiKey');
    const statusUrl = `${endpoint}/openai/v1/video/generations/jobs/${jobId}?api-version=${this.apiVersion}`;
    const pollInterval = 5000; // 5 seconds

    while (true) {
      throwIfVideoAborted(signal, true);
      const statusResponse = await fetch(statusUrl, {
        // NOSONAR -- Poll the accepted job sequentially with a cancellable wait.
        signal,
        headers: {
          'api-key': apiKey,
        },
      });

      if (!statusResponse.ok) {
        await statusResponse.body?.cancel().catch(() => undefined);
        throw new Error(`Failed to get job status: ${statusResponse.statusText}`);
      }

      const statusJson: any = await statusResponse.json(); // NOSONAR -- Poll the accepted job sequentially with a cancellable wait.
      const status: JobStatus | undefined = statusJson.status;

      if (status === 'succeeded') {
        const generations = statusJson.generations || [];

        if (!generations.length || !generations[0].id) {
          throw new Error('No generation found in the job result.');
        }

        // Download the video binary to upload to blob storage
        const generationId = generations[0].id;
        const videoUrl = `${endpoint}/openai/v1/video/generations/${generationId}/content/video?api-version=${this.apiVersion}`;
        const videoResponse = await fetch(videoUrl, {
          // NOSONAR -- Poll the accepted job sequentially with a cancellable wait.
          signal,
          headers: {
            'api-key': apiKey,
          },
        });

        if (!videoResponse.ok) {
          await videoResponse.body?.cancel().catch(() => undefined);
          throw new Error(`Failed to fetch generated video: ${videoResponse.statusText}`);
        }

        const bytes = new Uint8Array(await videoResponse.arrayBuffer()); // NOSONAR -- Poll the accepted job sequentially with a cancellable wait.
        throwIfVideoAborted(signal, true);
        return bytes;
      }

      if (status === 'failed' || status === 'cancelled') {
        throw new Error(`Video generation job failed or was cancelled. Status: ${status}`);
      }

      // For other states, wait and poll again
      await wait(pollInterval, undefined, { signal }); // NOSONAR -- Poll the accepted job sequentially with a cancellable wait.
    }
  }

  getModels(): VideoGenerationModelInfo[] {
    return [
      {
        id: 'azure/sora',
        providerModel: 'sora',
        displayName: 'Sora (Azure)',
        provider: 'Azure',
        type: 'video',
      },
      {
        id: 'azure/sora-2',
        providerModel: 'sora-2',
        displayName: 'Sora 2 (Azure)',
        provider: 'Azure',
        type: 'video',
      },
    ];
  }
}
