import { createHash, createHmac } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';

/** The HTTP window bounds in-flight memory independently of the Git pack size. */
export const gitRangeBytes = 512 * 1024;
export const gitRangeWindow = 4;
export const gitTransferTimeoutMs = 30 * 60_000;
export type GitManifest = { size: number; digest: string };
export type GitRange = GitManifest & { id: string; start: number; chunk: string };

export function validGitManifest(data: GitManifest) {
  return Number.isSafeInteger(data?.size) && data.size > 0 &&
    typeof data.digest === 'string' && /^[a-f0-9]{64}$/.test(data.digest);
}

export function gitRangeLength({ start, size }: Pick<GitRange, 'start' | 'size'>) {
  if (!Number.isSafeInteger(start) || start < 0 || start >= size || start % gitRangeBytes !== 0) {
    throw new RangeError('Invalid Git range');
  }
  return Math.min(gitRangeBytes, size - start);
}

export function gitRangeHeader(range: GitRange) {
  const end = range.start + gitRangeLength(range) - 1;
  return range.chunk ? 'bytes ' + range.start + '-' + end + '/' + range.size : 'bytes=' + range.start + '-' + end;
}

// The signed command binds this random, single-use ID to the original task,
// approved GitHub destination and grant. No reusable bearer token goes on the wire.
export function gitRangeMac(key: Buffer, range: GitRange, stamp: string) {
  const { id, start, size, digest, chunk } = range;
  return createHmac('sha256', key).update(JSON.stringify([
    'gaia-code-git-v1', id, chunk ? 'PUT' : 'GET', start, size, digest, chunk, stamp,
  ])).digest('hex');
}

export function gitDigest(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function readGitRange(file: FileHandle, start: number, length: number) {
  const data = Buffer.allocUnsafe(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await file.read(data, offset, length - offset, start + offset);
    if (!bytesRead) throw new Error('Incomplete Git range');
    offset += bytesRead;
  }
  return data;
}

export async function writeGitRange(file: FileHandle, start: number, data: Buffer) {
  let offset = 0;
  while (offset < data.length) {
    const { bytesWritten } = await file.write(data, offset, data.length - offset, start + offset);
    if (!bytesWritten) throw new Error('Incomplete Git write');
    offset += bytesWritten;
  }
}

export async function gitManifest(file: FileHandle, signal?: AbortSignal): Promise<GitManifest> {
  const { size } = await file.stat();
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('Invalid Git pack');
  const hash = createHash('sha256');
  for (let start = 0; start < size; start += gitRangeBytes) {
    signal?.throwIfAborted();
    hash.update(await readGitRange(file, start, Math.min(gitRangeBytes, size - start)));
  }
  return { size, digest: hash.digest('hex') };
}
