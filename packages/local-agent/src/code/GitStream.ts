import {
  gitDigest, gitRangeHeader, gitRangeMac, gitRangeBytes, gitRangeLength, gitRangeWindow, gitTransferTimeoutMs,
  readGitRange, writeGitRange, type GitManifest, type GitRange,
} from '@gaia-framework/action-executor-core/checkout';
import type { FileHandle } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { trimTrailingSlash } from '../transport/urls.js';
import { guard } from './Grant.js';

export type GitEndpoint = { api: string; key: Buffer; scope?: [string, string, boolean] };
export class InterruptedRange extends Error {}

function backend(api: string, id: string) {
  guard(typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id));
  const url = new URL(trimTrailingSlash(api) + '/code/git-transfer/' + id);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  guard(!url.username && !url.password && !url.search && !url.hash &&
    (url.protocol === 'https:' || (local && url.protocol === 'http:')));
  return url;
}

function headers(range: GitRange, stamp: string, key: Buffer): Record<string, string> {
  const common = {
    'X-GAIA-Sequence': stamp, 'X-GAIA-Size': String(range.size), 'X-GAIA-SHA256': range.digest,
    'X-GAIA-Signature': gitRangeMac(key, range, stamp), 'Accept-Encoding': 'identity',
  };
  if (!range.chunk) return { ...common, Range: gitRangeHeader(range) };
  return { ...common, 'Content-Range': gitRangeHeader(range), 'Content-Type': 'application/octet-stream',
    'X-GAIA-Chunk-SHA256': range.chunk };
}

async function download(response: Response, range: GitRange) {
  const length = gitRangeLength(range);
  const expected = 'bytes ' + range.start + '-' + (range.start + length - 1) + '/' + range.size;
  if (response.status !== 206 || response.headers.get('content-range') !== expected ||
    response.headers.get('content-length') !== String(length) || response.headers.has('content-encoding') ||
    response.headers.get('content-type') !== 'application/octet-stream') {
    await response.body?.cancel();
    throw new Error('Invalid Git range');
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length !== length) throw new InterruptedRange();
  return bytes;
}

/** One signed operation creates a bounded window of independently retryable requests. */
export class GitStream {
  private sequence = 0;
  private readonly url: URL;
  private readonly signal: AbortSignal;

  constructor(private readonly endpoint: GitEndpoint, private readonly id: string, signal?: AbortSignal) {
    this.url = backend(endpoint.api, id);
    const timeout = AbortSignal.timeout(gitTransferTimeoutMs);
    this.signal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  private async request(range: GitRange, bytes?: Buffer<ArrayBuffer>) {
    const result = await fetch(this.url, {
      method: bytes ? 'PUT' : 'GET', redirect: 'error', body: bytes,
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(30_000)]),
      headers: headers(range, String(++this.sequence), this.endpoint.key),
    });
    if ([408, 429, 500, 502, 503, 504].includes(result.status)) {
      await result.body?.cancel();
      throw new InterruptedRange();
    }
    if (!bytes) return download(result, range);
    await result.body?.cancel();
    guard(result.status === 204);
  }

  private async exchange(range: GitRange, bytes?: Buffer<ArrayBuffer>) {
    for (let attempt = 0; ; attempt++) {
      this.signal.throwIfAborted();
      try {
        return await this.request(range, bytes);
      } catch (error) {
        this.signal.throwIfAborted();
        if (!(error instanceof InterruptedRange || error instanceof TypeError ||
          (error instanceof Error && error.name === 'TimeoutError'))) throw error;
        if (attempt >= 5) throw new InterruptedRange();
        await delay(250 * 2 ** attempt, undefined, { signal: this.signal });
      }
    }
  }

  private async transfer(file: FileHandle, pack: GitManifest, start: number, push: boolean) {
    const bytes = push ? await readGitRange(file, start, gitRangeLength({ ...pack, start })) : undefined;
    const range = { ...pack, id: this.id, start, chunk: bytes ? gitDigest(bytes) : '' };
    const received = await this.exchange(range, bytes);
    if (received) await writeGitRange(file, start, received);
  }

  async copy(file: FileHandle, pack: GitManifest, check: () => Promise<void>, progress?: { offset: number }) {
    let offset = progress?.offset ?? 0;
    while (offset < pack.size) {
      this.signal.throwIfAborted();
      await check();
      const requests: Promise<void>[] = [];
      for (let n = 0; n < gitRangeWindow && offset < pack.size; n++, offset += gitRangeBytes) {
        requests.push(this.transfer(file, pack, offset, !progress));
      }
      // Join all ranges before reusing or deleting the scratch descriptor.
      const failed = (await Promise.allSettled(requests)).find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
      if (progress) progress.offset = Math.min(offset, pack.size);
    }
  }
}
