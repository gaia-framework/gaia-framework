import { setTimeout as delay } from 'node:timers/promises';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import { z } from 'zod';
import {
  isViduVideoModel,
  viduVideoModels,
  viduDurationRange,
  VideoGenerationFailure,
} from '../../../../domain/models/videos/VideoGenerationRequest.js';
import type { GenerateVideoParams, VideoGenerationProvider } from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import type { RemoteMediaFetcher } from '../../../../domain/ports/services/media/RemoteMediaFetcher.js';
import CoreTypes from '../../../di/types.js';
import { videoProviderRequest } from '../VideoProviderRequest.js';
import { createViduRequest } from './ViduVideoRequest.js';

const configPath = 'ai.videos.providers.vidu';
const displayNames = {
  'vidu/viduq3-pro': 'Vidu Q3 Pro',
  'vidu/viduq3-turbo': 'Vidu Q3 Turbo',
  'vidu/viduq4-preview': 'Vidu Q4 Preview',
} as const;
const taskId = z.string().regex(/^[\w-]{1,128}$/);
const insufficientCredits = z.object({ message: z.literal('insufficient credits') });
const createdTask = z.object({ task_id: taskId });
const taskResult = z.object({
  id: taskId,
  state: z.enum(['created', 'queueing', 'processing', 'success', 'failed', 'canceled', 'cancelled']),
  creations: z.array(z.object({ url: z.url({ protocol: /^https$/ }) })).nullish(),
});

interface Connection {
  base: URL;
  apiKey: string;
}

async function request(connection: Connection, path: string, signal: AbortSignal, body?: object) {
  const response = await fetch(new URL(path, connection.base), {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Token ${connection.apiKey}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body ? JSON.stringify(body) : undefined,
    signal,
    redirect: 'error',
  });

  if (response.status === 400 || response.status === 402) {
    const error = await response.json().catch(() => undefined);
    if (insufficientCredits.safeParse(error).success) {
      throw new VideoGenerationFailure('video_provider_rejected', 402,
        'Vidu reported insufficient credits for this request. Check the model and billing in your Vidu account.');
    }
  }

  if (!response.ok) {
    if (!response.bodyUsed) await response.body?.cancel();
    throw Object.assign(new Error(`Vidu returned HTTP ${response.status}.`), { status: response.status });
  }

  return response;
}

function transientReadFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;

  const status = 'status' in error ? error.status : undefined;
  if (typeof status === 'number') return status === 408 || status === 429 || status >= 500;

  const code = 'code' in error ? error.code : undefined;
  return error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError' ||
    ['EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE'].includes(String(code)) ||
    transientReadFailure(error.cause);
}

// Retry only reads of an existing task or its output. Repeating creation can incur a second charge.
async function readWithRetry<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await read();
    } catch (error) {
      if (attempt >= 3 || !transientReadFailure(error)) throw error;
      await delay(500 * 2 ** attempt, undefined, { signal });
    }
  }
}

@injectable()
export class ViduVideoGenerationProvider implements VideoGenerationProvider {
  readonly id = 'vidu';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly media: RemoteMediaFetcher,
  ) {}

  private connection(): Connection | undefined {
    const apiKey = this.config.getOptionalString(`${configPath}.apiKey`)?.trim();
    if (!this.config.getOptionalBoolean(`${configPath}.enabled`) || !apiKey) return undefined;

    const base = new URL(this.config.getOptionalString(`${configPath}.apiUrl`) || 'https://api.vidu.com/ent/v2');
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
      throw new Error('Vidu requires an HTTPS API URL without credentials, query or fragment.');
    }

    base.pathname = base.pathname.replace(/\/?$/, '/');
    return { base, apiKey };
  }

  getModels() {
    if (!this.connection()) return [];

    return viduVideoModels.map(id => ({
      id,
      provider: 'Vidu',
      providerModel: id.slice('vidu/'.length),
      displayName: displayNames[id],
      type: 'video' as const,
      capabilities: {
        textToVideo: true,
        imageToVideo: true,
        referenceImages: false,
        firstLastFrames: false,
        aspectRatios: ['16:9', '9:16'],
        resolutions: ['720p'],
        maxReferences: 1,
        videoEditing: false,
        videoExtension: false,
        durationControl: true,
        durationSeconds: {
          textToVideo: viduDurationRange(id, 'textToVideo'),
          imageToVideo: viduDurationRange(id, 'imageToVideo'),
        },
      },
    }));
  }

  async generateVideo(input: GenerateVideoParams): Promise<Uint8Array> {
    const connection = this.connection();
    const model = input.model ?? viduVideoModels[0];

    if (!connection || !isViduVideoModel(model)) {
      throw new VideoGenerationFailure('video_model_unavailable', 503, 'The requested Vidu model is unavailable.');
    }

    const deadline = AbortSignal.timeout(600_000);
    const signal = input.abortSignal ? AbortSignal.any([deadline, input.abortSignal]) : deadline;
    const { route, body } = await createViduRequest(model, input);

    const id = await videoProviderRequest(async () => {
      const response = await request(connection, route, signal, body);
      return createdTask.parse(await response.json()).task_id;
    }, signal, 'creation');

    try {
      return await videoProviderRequest(() => this.fetchVideo(connection, id, signal), signal, 'completion');
    } finally {
      if (signal.aborted) {
        // Only queued tasks may still be cancellable. Never retry a generation on an uncertain outcome.
        await request(connection, `tasks/${id}/cancel`, AbortSignal.timeout(5000), {})
          .then(response => response.body?.cancel()).catch(() => undefined);
      }
    }
  }

  private async fetchVideo(connection: Connection, id: string, signal: AbortSignal): Promise<Uint8Array> {
    while (true) {
      const task = await readWithRetry(async () => {
        const response = await request(connection, `tasks/${id}/creations`, signal);
        return taskResult.parse(await response.json());
      }, signal);

      if (task.id !== id) throw new Error('Unexpected Vidu task ID.');

      if (['created', 'queueing', 'processing'].includes(task.state)) {
        await delay(5000, undefined, { signal });
        continue;
      }

      const url = task.creations?.[0]?.url;
      if (task.state !== 'success' || !url) {
        throw new VideoGenerationFailure('video_provider_failed', 502, 'Vidu did not complete the video.');
      }

      const { buffer } = await readWithRetry(() => this.media.fetch(url, {
        defaultMimeType: 'video/mp4', maximumBytes: 128 * 1024 ** 2, timeoutMs: 60_000, abortSignal: signal,
      }), signal);

      if (buffer.length < 12 || buffer.toString('ascii', 4, 8) !== 'ftyp') {
        throw new Error('Vidu returned an invalid MP4.');
      }

      signal.throwIfAborted();
      return buffer;
    }
  }
}
