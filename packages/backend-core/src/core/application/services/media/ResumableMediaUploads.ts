import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import type { ConfigService } from '@gaia-framework/config';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { DEFAULT_AUDIO_UPLOAD_BYTES, UPLOAD_PART_BYTES, videoUploadLimit } from '../../../domain/models/media/VideoUpload.js';
import type { MediaAppService } from './MediaAppService.js';

const hex = /^[a-f0-9]{64}$/;
const ttl = 24 * 60 * 60 * 1000;
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const invalid = () => new AppError(400, 'Invalid upload manifest or part.', { code: 'invalid_upload_part' });
const expired = () => new AppError(404, 'Start the upload again.', { code: 'upload_not_found' });

export const uploadManifest = z.object({
  fileName: z.string().min(1).max(512),
  mimeType: z.enum(['video/mp4', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg', 'audio/webm']),
  size: z.int().positive(),
  partHashes: z.array(z.string().regex(hex)).min(1).max(128),
}).strict();

type Manifest = z.infer<typeof uploadManifest>;

async function atomicFile(path: string, data: string | Buffer) {
  const pending = path + '.' + randomUUID();
  try {
    await writeFile(pending, data, { flag: 'wx', mode: 0o600 });
    await rename(pending, path);
  } finally {
    await rm(pending, { force: true });
  }
}

/** Each API node uses the same private staging volume in a multi-node deployment.
 * Reposting the manifest recovers verified parts without a process-local session. */
export class ResumableMediaUploads {
  private readonly root: string;
  private readonly finishing = new Set<string>();
  private cleanupAfter = 0;
  private sweeping = false;

  constructor(private readonly media: MediaAppService, private readonly config?: ConfigService) {
    this.root = join(config?.getOptionalString?.('objectStorage.uploadStagingDirectory') || tmpdir(), 'gaia-media-parts-v1');
  }

  private directory(user: string, id: string) {
    if (!hex.test(id)) throw expired();
    return join(this.root, digest(user), id);
  }

  private validate(value: unknown) {
    const parsed = uploadManifest.safeParse(value);
    if (!parsed.success) throw invalid();
    const manifest = parsed.data;
    const maximum = manifest.mimeType === 'video/mp4'
      ? videoUploadLimit(this.config?.getOptionalNumber('objectStorage.maxVideoUploadBytes'))
      : this.config?.getOptionalNumber('objectStorage.maxAudioUploadBytes') ?? DEFAULT_AUDIO_UPLOAD_BYTES;
    if (manifest.size > maximum) throw new AppError(413, 'Recording exceeds the upload limit.', { code: 'media_upload_too_large' });
    if (Math.ceil(manifest.size / UPLOAD_PART_BYTES) !== manifest.partHashes.length) throw invalid();
    return manifest;
  }

  async begin(user: string, value: unknown) {
    const manifest = this.validate(value);
    const json = JSON.stringify(manifest);
    const uploadId = digest(json);
    const dir = this.directory(user, uploadId);
    const owner = join(this.root, digest(user));
    await mkdir(owner, { recursive: true, mode: 0o700 });
    if (!this.sweeping && Date.now() >= this.cleanupAfter) {
      this.cleanupAfter = Date.now() + 60 * 60 * 1000;
      this.sweeping = true;
      void this.sweep().catch(() => { this.cleanupAfter = 0; }).finally(() => { this.sweeping = false; });
    }

    await this.lock(owner, 'begin', async () => {
      const sessions = (await readdir(owner)).filter(name => hex.test(name));
      if (!sessions.includes(uploadId) && sessions.length >= 8) {
        await this.expire(owner);
        if ((await readdir(owner)).filter(name => hex.test(name)).length >= 8) {
          throw new AppError(429, 'Finish an existing upload before starting another.');
        }
      }
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await atomicFile(join(dir, 'manifest'), json);
    });
    const available = new Set(await readdir(dir));
    const missingParts = manifest.partHashes.map((_, i) => i).filter(i => !available.has(String(i)));
    return { uploadId, missingParts };
  }

  private async load(dir: string) {
    const json = await readFile(join(dir, 'manifest'), 'utf8').catch(() => undefined);
    if (!json) throw expired();
    return this.validate(JSON.parse(json));
  }

  async put(user: string, id: string, index: number, bytes: Buffer) {
    const dir = this.directory(user, id);
    const manifest = await this.load(dir);
    const length = Math.min(UPLOAD_PART_BYTES, manifest.size - index * UPLOAD_PART_BYTES);
    if (!Buffer.isBuffer(bytes) || bytes.length !== length || digest(bytes) !== manifest.partHashes[index]) throw invalid();
    await atomicFile(join(dir, String(index)), bytes);
  }

  private async assemble(dir: string, path: string, manifest: Manifest, signal: AbortSignal) {
    const output = await open(path, 'wx', 0o600);
    try {
      for (const [index, hash] of manifest.partHashes.entries()) {
        signal.throwIfAborted();
        const part = join(dir, String(index));
        const bytes = await readFile(part, { signal }).catch(() => undefined);
        if (!bytes || digest(bytes) !== hash) {
          if (bytes) await rm(part, { force: true });
          throw new AppError(409, 'Resume the upload to supply missing parts.', { code: 'upload_incomplete' });
        }
        await output.writeFile(bytes, { signal });
      }
      if ((await output.stat()).size !== manifest.size) throw invalid();
    } finally {
      await output.close();
    }
  }

  async complete(user: string, id: string, signal: AbortSignal) {
    const dir = this.directory(user, id);
    if (this.finishing.has(dir) || this.finishing.size >= 2) throw new AppError(429, 'Upload finalization is busy. Try again.');
    this.finishing.add(dir);
    try {
      return await this.lock(dir, 'complete', () => this.finalize(user, dir, signal));
    } finally {
      this.finishing.delete(dir);
    }
  }

  private async finalize(user: string, dir: string, signal: AbortSignal) {
    const path = join(dir, randomUUID());
    try {
      const manifest = await this.load(dir);
      await this.assemble(dir, path, manifest, signal);
      const input = { path, fileName: manifest.fileName, size: manifest.size };
      const result = manifest.mimeType === 'video/mp4'
        ? await this.media.uploadVideo(user, input, signal)
        : await this.media.uploadAudio(user, { ...input, mimeType: manifest.mimeType }, signal);
      await this.discard(dir);
      return result;
    } catch (error) {
      if (error instanceof AppError && [413, 415].includes(error.statusCode)) await this.discard(dir);
      throw error;
    } finally {
      await rm(path, { force: true }).catch(() => undefined);
    }
  }

  private async discard(dir: string) {
    // Detach atomically so cleanup cannot remove files in a subsequent upload of the same content.
    const trash = dir + '.discard-' + randomUUID();
    try {
      await rename(dir, trash);
      await rm(trash, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Expired uploads and interrupted cleanup are reclaimed by the sweep.
    }
  }

  private async lock<T>(dir: string, name: 'begin' | 'complete', action: () => Promise<T>) {
    const path = join(dir, '.' + name);
    const staleMs = name === 'begin' ? 30_000 : 30 * 60_000;
    const existing = await stat(path).catch(() => undefined);
    if (existing && Date.now() - existing.mtimeMs > staleMs) await rm(path, { force: true });
    const token = randomUUID();
    try {
      await writeFile(path, token, { flag: 'wx', mode: 0o600 });
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') throw expired();
      if (code !== 'EEXIST') throw cause;
      throw new AppError(429, 'This upload is already being prepared. Try again shortly.');
    }
    try {
      return await action();
    } finally {
      if (await readFile(path, 'utf8').catch(() => undefined) === token) await rm(path, { force: true });
    }
  }

  private async expire(owner: string) {
    for (const name of await readdir(owner)) {
      if (!hex.test(name) && !/^[a-f0-9]{64}\.discard-[a-f0-9-]{36}$/.test(name)) continue;
      const path = join(owner, name);
      const info = await stat(path).catch(() => undefined);
      if (info?.isDirectory() && info.mtimeMs < Date.now() - ttl && !this.finishing.has(path)) {
        await rm(path, { recursive: true, force: true });
      }
    }
  }

  private async sweep() {
    for (const owner of await readdir(this.root)) {
      if (hex.test(owner)) await this.expire(join(this.root, owner));
    }
  }
}
