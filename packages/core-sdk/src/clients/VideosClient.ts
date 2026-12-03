import type { GenerateVideoParams, GenerateVideoResponse } from '../models/videos';
import type { Transport } from '../transport';
import type { RequestOptions } from '../types';

export class VideosClient {
  constructor(private readonly transport: Transport) {}

  async generateVideo(
    params: GenerateVideoParams,
    options?: RequestOptions,
  ): Promise<GenerateVideoResponse> {
    const response = await this.transport.request(
      '/videos',
      {
        method: 'POST',
        signal: options?.signal,
        headers: { ...options?.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      },
      options?.token,
    );

    if (!response.ok) {
      const failure = (await response.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
        uncertain?: boolean;
      };

      throw Object.assign(new Error(failure.error ?? 'Video generation failed'), {
        code: failure.code,
        status: response.status,
        uncertain: failure.uncertain,
      });
    }

    return response.json();
  }
}
