import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { FileState, type Content, type Files, type Part } from '@google/genai';
import type { RedisClientManager } from '../../../../../../../shared/cache/redis/RedisClientManager.js';
import type { GoogleModelProfile } from '../GoogleConfig.js';
import { videoProcessingOptions } from './GoogleVideoProcessing.js';

interface FileReference {
  name: string;
  uri: string;
  expires: number;
}

const preparationTimeout = 120_000;
// Both keys share a Redis Cluster slot. A paused worker must not overwrite its successor's reference.
const publishUnderLease = "if redis.call('get', KEYS[2]) == ARGV[1] then return redis.call('set', KEYS[1], ARGV[2], 'PXAT', ARGV[3]) end return nil";
const releaseLease = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0";

/** Exchanges already authorized, resolved media for temporary Files API references at the wire boundary. */
export class GoogleVideoFiles {
  private readonly scope: string;
  private readonly local = new Map<string, FileReference>();
  private readonly pending = new Map<string, { work: Promise<FileReference>; owner: AbortSignal }>();

  constructor(private readonly files: Files, key: string, private readonly redis?: RedisClientManager) {
    this.scope = createHash('sha256').update(key).digest('hex');
  }

  async dispatch<T>(messages: readonly Content[], profile: GoogleModelProfile, signal: AbortSignal | null | undefined,
    request: (contents: Content[]) => Promise<T>): Promise<T> {
    const prepared = await this.prepare(messages, profile, signal);

    try {
      return await request(prepared);
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      if ((status !== 403 && status !== 404) || !messages.some(message =>
        message.parts?.some(part => part.inlineData?.mimeType === 'video/mp4'))) throw error;

      // A file can disappear between files.get and inference. Retry only if revalidation replaced a file.
      const refreshed = await this.prepare(messages, profile, signal);
      const changed = refreshed.some((message, i) => message.parts?.some((part, j) =>
        part.fileData?.fileUri !== prepared[i].parts?.[j]?.fileData?.fileUri));
      if (!changed) throw error;

      return request(refreshed);
    }
  }

  async prepare(messages: readonly Content[], profile: GoogleModelProfile, signal?: AbortSignal | null): Promise<Content[]> {
    const result: Content[] = [];

    for (const message of messages) {
      if (!message.parts?.some(part => part.inlineData?.mimeType === 'video/mp4')) {
        result.push(message);
        continue;
      }
      if (!profile.info.inputModalities?.includes('video')) throw new Error('The selected model cannot inspect video.');

      const parts: Part[] = [];

      for (const part of message.parts) {
        const blob = part.inlineData;
        if (blob?.mimeType !== 'video/mp4') {
          parts.push(part);
          continue;
        }
        if (!blob.data || !blob.displayName) throw new Error('Video attachment is unavailable.');

        const key = `gemini:video:{${this.scope}:${blob.displayName}}`;
        const timeout = AbortSignal.timeout(preparationTimeout);
        const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;

        const file = await this.resolve(key, blob.data, deadline);
        parts.push({
          fileData: { mimeType: blob.mimeType, fileUri: file.uri },
          ...videoProcessingOptions(profile),
        });
      }

      result.push({ ...message, parts });
    }

    return result;
  }

  private async resolve(key: string, data: string, signal: AbortSignal): Promise<FileReference> {
    signal.throwIfAborted();
    const pending = this.pending.get(key);
    if (pending) {
      // A cancelled owner must not poison another active request for the same video.
      let stop!: () => void;
      const cancelled = new Promise<never>((_, reject) => {
        stop = () => reject(signal.reason);
        signal.addEventListener('abort', stop, { once: true });
      });

      try {
        return await Promise.race([pending.work, cancelled]);
      } catch (error) {
        signal.throwIfAborted();
        if (!pending.owner.aborted) throw error;

        return this.resolve(key, data, signal);
      } finally {
        signal.removeEventListener('abort', stop);
      }
    }

    const work = this.resolveFile(key, data, signal);
    this.pending.set(key, { work, owner: signal });

    try {
      return await work;
    } finally {
      this.pending.delete(key);
    }
  }

  private async cached(key: string, signal: AbortSignal): Promise<FileReference | undefined> {
    const client = this.redis?.getClient();
    const raw = client ? await client.get(key) : undefined;
    const ref: FileReference | undefined = client ? raw ? JSON.parse(raw) : undefined : this.local.get(key);
    if (!ref || ref.expires <= Date.now()) return;

    try {
      const file = await this.files.get({ name: ref.name, config: { abortSignal: signal } });
      if (file.state === FileState.ACTIVE && file.uri === ref.uri) return ref;
    } catch (error) {
      const status = (error as { status?: number }).status;
      // The Files API can return permission denied for a deleted file.
      if (status !== 404 && status !== 403) throw error;
    }
  }

  private async resolveFile(key: string, data: string, signal: AbortSignal): Promise<FileReference> {
    const client = this.redis?.getClient();
    const token = randomUUID();
    const lock = key + ':upload';

    for (;;) {
      signal.throwIfAborted();

      const existing = await this.cached(key, signal);
      if (existing) return existing;
      if (!client || await client.set(lock, token, { NX: true, PX: preparationTimeout + 5000 })) break;

      await sleep(250, undefined, { signal });
    }

    try {
      // Another worker can finish between the first cache lookup and lease acquisition.
      const shared = client && await this.cached(key, signal);
      if (shared) return shared;

      const ref = await this.upload(data, signal);
      signal.throwIfAborted();
      if (client) {
        await client.eval(publishUnderLease, { keys: [key, lock], arguments: [token, JSON.stringify(ref), String(ref.expires)] });
      } else {
        this.local.delete(key);
        if (this.local.size >= 128) this.local.delete(this.local.keys().next().value!);

        this.local.set(key, ref);
      }

      return ref;
    } finally {
      if (client) await client.eval(releaseLease, { keys: [lock], arguments: [token] });
    }
  }

  private async upload(data: string, signal: AbortSignal): Promise<FileReference> {
    const bytes = Uint8Array.from(Buffer.from(data, 'base64'));

    let file = await this.files.upload({ file: new Blob([bytes], { type: 'video/mp4' }),
      config: { mimeType: 'video/mp4', abortSignal: signal } });
    const name = file.name;
    if (!name) throw new Error('Google did not return a video file name.');

    while (file.state === FileState.PROCESSING) {
      await sleep(750, undefined, { signal });
      file = await this.files.get({ name, config: { abortSignal: signal } });
    }

    const expires = Date.parse(file.expirationTime ?? '') - 60_000;
    if (file.state !== FileState.ACTIVE || !file.uri || !(expires > Date.now())) {
      throw new Error('Google could not prepare the uploaded video.');
    }

    return { name, uri: file.uri, expires };
  }
}
