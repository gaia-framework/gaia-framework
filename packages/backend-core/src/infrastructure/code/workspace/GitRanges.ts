import {
  gitDigest, gitRangeHeader, gitRangeLength, gitRangeMac, gitRangeWindow, validGitManifest,
  type GitManifest, type GitRange,
} from '@gaia-framework/action-executor-core/checkout';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { requireCode } from '../../../modules/code/domain/Session.js';

export function permit(condition: unknown): asserts condition {
  requireCode(condition, 'Git transfer unavailable.', 403);
}

function header(req: Request, key: string) {
  const value = req.get(key);
  permit(value);
  return value;
}

function position(req: Request, upload: boolean) {
  const value = header(req, upload ? 'Content-Range' : 'Range');
  const start = Number(value.slice(6, value.indexOf('-')));
  return { value, start };
}

/** A small replay window tolerates concurrency and retries without a pack-sized journal. */
export class RangeAuthorization {
  private high = 0;
  private readonly used = new Set<number>();

  constructor(private readonly key: Buffer) {}

  authenticate(req: Request, id: string, upload: boolean): GitRange {
    permit(req.method === (upload ? 'PUT' : 'GET'));
    const { value, start } = position(req, upload);
    const size = header(req, 'X-GAIA-Size');
    permit(/^[1-9]\d*$/.test(size));
    const range = {
      id, start, size: Number(size), digest: header(req, 'X-GAIA-SHA256'),
      chunk: upload ? header(req, 'X-GAIA-Chunk-SHA256') : '',
    };
    permit(validGitManifest(range) && value === gitRangeHeader(range));
    if (upload) {
      permit(/^[a-f0-9]{64}$/.test(range.chunk) && header(req, 'Content-Type') === 'application/octet-stream' &&
        !req.get('Content-Encoding') && header(req, 'Content-Length') === String(gitRangeLength(range)));
    }
    const stamp = header(req, 'X-GAIA-Sequence');
    const signature = header(req, 'X-GAIA-Signature');
    permit(/^[a-f0-9]{64}$/.test(signature) &&
      timingSafeEqual(Buffer.from(signature), Buffer.from(gitRangeMac(this.key, range, stamp))));
    permit(/^[1-9]\d*$/.test(stamp));
    this.admit(Number(stamp));
    return range;
  }

  private admit(n: number) {
    const window = gitRangeWindow * 16;
    permit(Number.isSafeInteger(n) && n > 0 && n > this.high - window && !this.used.has(n));
    this.high = Math.max(n, this.high);
    for (const previous of this.used) if (previous <= this.high - window) this.used.delete(previous);
    this.used.add(n);
  }
}

export async function uploadBytes(req: Request, range: GitRange) {
  if (Buffer.isBuffer(req.body)) {
    permit(req.body.length === gitRangeLength(range) && gitDigest(req.body) === range.chunk);
    return req.body as Buffer;
  }
  const data = Buffer.allocUnsafe(gitRangeLength(range));
  let length = 0;
  for await (const part of req) {
    permit(Buffer.isBuffer(part) && part.length + length <= data.length);
    length += part.copy(data, length);
  }
  permit(length === data.length && gitDigest(data) === range.chunk);
  return data;
}

export function samePack(expected: GitManifest | undefined, actual: GitManifest) {
  permit(expected && expected.size === actual.size && expected.digest === actual.digest);
}
