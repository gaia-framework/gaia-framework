import { openAsBlob } from 'node:fs';
import { stat } from 'node:fs/promises';
import { MAX_HOSTED_VIDEO_BYTES } from '../../../../../../domain/models/media/VideoUpload.js';
import { createAIExecutionFailure } from '../../../../../../domain/errors/AIExecutionFailure.js';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { toFile, type OpenAI } from 'openai';
import type { RedisClientManager } from '../../../../../../../shared/cache/redis/RedisClientManager.js';

interface FileReference {
  id: string;
  expires: number;
}

interface Upload {
  client: OpenAI;
  userId: string;
  mediaId: string;
  range?: [number, number];
  seconds: number;
  maxBytes?: number;
  load: (signal: AbortSignal) => Promise<Uint8Array | string>;
}

const timeout = 180_000;
const validFileId = /^file-[A-Za-z0-9_-]+$/;
const publish = "if redis.call('get', KEYS[2]) == ARGV[1] then return redis.call('set', KEYS[1], ARGV[2], 'PXAT', ARGV[3]) end return nil";
const unlock = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0";

function cacheKey({ client, userId, mediaId, range, seconds, maxBytes }: Upload): string {
  if (!client.apiKey) throw new Error('Hosted video requires a resolved OpenAI credential.');

  const digest = createHash('sha256').update(JSON.stringify([
    client.baseURL, client.organization, client.project, client.apiKey, userId, mediaId, range, seconds, maxBytes,
  ])).digest('hex');
  return 'openai:video:{' + digest + '}';
}

/** Invoked only after GAIA has authorized this user's source media for the current run. */
export class OpenAIHostedVideoFiles {
  private readonly local = new Map<string, FileReference>();
  private readonly uploading = new Set<string>();

  constructor(private readonly redis?: RedisClientManager) {}

  async resolve(upload: Upload, abort?: AbortSignal | null): Promise<string> {
    // Allow a full lease to elapse after a worker crash, then a full upload window.
    const signal = AbortSignal.any([AbortSignal.timeout(2 * timeout + 10_000), ...(abort ? [abort] : [])]);
    const key = cacheKey(upload);
    const lock = key + ':upload';
    const token = randomUUID();
    const redis = this.redis?.getClient();

    for (;;) {
      signal.throwIfAborted();
      const existing = await this.cached(key, upload.client, signal);
      if (existing) return existing;

      if (redis ? await redis.set(lock, token, { NX: true, PX: timeout + 5000 }) : !this.uploading.has(key)) break;
      await sleep(250, undefined, { signal });
    }

    this.uploading.add(key);
    try {
      // A different worker may have finished just before we acquired the lease.
      const shared = await this.cached(key, upload.client, signal);
      if (shared) return shared;

      const ref = await this.create(upload, AbortSignal.any([signal, AbortSignal.timeout(timeout)]));
      if (redis) {
        await redis.eval(publish, { keys: [key, lock], arguments: [token, JSON.stringify(ref), String(ref.expires)] });
      } else {
        this.local.delete(key);
        if (this.local.size >= 128) this.local.delete(this.local.keys().next().value!);
        this.local.set(key, ref);
      }

      return ref.id;
    } finally {
      this.uploading.delete(key);
      if (redis) await redis.eval(unlock, { keys: [lock], arguments: [token] });
    }
  }

  private async cached(key: string, client: OpenAI, signal: AbortSignal): Promise<string | undefined> {
    const redis = this.redis?.getClient();
    const raw = await redis?.get(key);
    let ref: FileReference | undefined;
    try {
      ref = redis ? raw && JSON.parse(raw) : this.local.get(key);
    } catch {
      return;
    }
    if (!ref || !(ref.expires > Date.now()) || !validFileId.test(ref.id)) return;

    try {
      const file = await client.files.retrieve(ref.id, { signal });
      if (file.id === ref.id && (file.expires_at ?? 0) * 1000 > Date.now() + 60_000) return ref.id;
    } catch (error) {
      if ((error as { status?: number }).status !== 404) throw error;
    }
  }

  private async create(upload: Upload, signal: AbortSignal): Promise<FileReference> {
    const bytes = await upload.load(signal);
    const size = typeof bytes === 'string' ? (await stat(bytes)).size : bytes.length;
    if (!size || size > Math.min(upload.maxBytes ?? MAX_HOSTED_VIDEO_BYTES, MAX_HOSTED_VIDEO_BYTES)) {
      throw createAIExecutionFailure('media_input_too_large');
    }
    const file = await upload.client.files.create({
      purpose: 'user_data',
      file: typeof bytes === 'string'
        ? new File([await openAsBlob(bytes)], 'video.mp4', { type: 'video/mp4' })
        : await toFile(bytes, 'video.mp4', { type: 'video/mp4' }),
      expires_after: { anchor: 'created_at', seconds: upload.seconds },
    }, { signal, maxRetries: 0 });
    const expires = (file.expires_at ?? 0) * 1000 - 60_000;

    if (!validFileId.test(file.id) || !(expires > Date.now())) throw new Error('OpenAI did not return a usable expiring video.');
    return { id: file.id, expires };
  }
}
