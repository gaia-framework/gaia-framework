import type { GenerateMusicParams, GenerateMusicResponse, MusicCatalog } from '../models/music';
import type { Transport } from '../transport';
import type { RequestOptions } from '../types';

export class MusicClient {
  constructor(private readonly transport: Transport) {}

  /** The v1 general model catalog is a closed union. Music has its own opt-in catalog. */
  async listModels(options?: RequestOptions): Promise<MusicCatalog> {
    const response = await this.transport.request(
      '/music/models',
      { method: 'GET', signal: options?.signal, headers: options?.headers },
      options?.token,
    );

    if (!response.ok) {
      throw new Error(`Failed to get music models: ${response.status} ${response.statusText}`);
    }

    return response.json();
  }

  /** Use library delivery to continue after disconnect and notify the owner when the music is ready. */
  async generateMusic(
    params: GenerateMusicParams,
    options?: RequestOptions & { delivery?: 'library' },
  ): Promise<GenerateMusicResponse> {
    const response = await this.transport.request(
      options?.delivery === 'library' ? '/music?delivery=library' : '/music',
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

      throw Object.assign(new Error(failure.error ?? 'Music generation failed'), {
        code: failure.code,
        status: response.status,
        uncertain: failure.uncertain,
        completionNotified: failure.completionNotified,
      });
    }

    return response.json();
  }
}
