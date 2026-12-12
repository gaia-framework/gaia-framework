import type { GenerateVideoParams, GenerateVideoResponse } from '../models/videos';
import type { Transport } from '../transport';
import type { RequestOptions } from '../types';

export class VideosClient {
  constructor(private readonly transport: Transport) {}

  /** Use library delivery to continue after disconnect and notify the owner when the video is ready. */
  async generateVideo(
    params: GenerateVideoParams,
    options?: RequestOptions & { delivery?: 'library' },
  ): Promise<GenerateVideoResponse> {
    const response = await this.transport.request(
      options?.delivery === 'library' ? '/videos?delivery=library' : '/videos',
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
        completionNotified?: boolean;
      };

      throw Object.assign(new Error(failure.error ?? 'Video generation failed'), {
        code: failure.code,
        status: response.status,
        uncertain: failure.uncertain,
        completionNotified: failure.completionNotified,
      });
    }

    return response.json();
  }
}
