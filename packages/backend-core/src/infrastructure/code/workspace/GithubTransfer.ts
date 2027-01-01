import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { CodeError, requireCode } from '../../../modules/code/domain/Session.js';

// Keep base64 plus signed command metadata inside the default 16 KiB event.
const chunkBytes = 9 * 1024;
export type Part = { index: number; count: number; data: string };
type Ack = { received: number; complete: boolean };
type Request = { transfer: string; index: number };

/** Only one signed packet is in flight. No pack-sized allocation or packet-count ceiling. */
export async function sendGithubPack(path: string, signal: AbortSignal, send: (part: Part & Request) => Promise<Ack>) {
  signal.throwIfAborted();
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    requireCode(Number.isSafeInteger(size) && size > 0, 'Invalid GitHub update.', 409);
    const count = Math.ceil(size / chunkBytes);
    const transfer = randomUUID();
    const buffer = Buffer.alloc(chunkBytes);
    for (let index = 0; index < count; index++) {
      signal.throwIfAborted();
      const length = Math.min(chunkBytes, size - index * chunkBytes);
      let offset = 0;
      while (offset < length) {
        const { bytesRead } = await file.read(buffer, offset, length - offset);
        requireCode(bytesRead > 0, 'Incomplete GitHub update.', 409);
        offset += bytesRead;
      }
      const ack = await send({ transfer, index, count, data: buffer.toString('base64', 0, length) });
      requireCode(ack?.received === index + 1 && ack.complete === (index + 1 === count),
        'GitHub update interrupted.', 409);
    }
  } finally {
    await file.close();
  }
}

function decode(data: string, limit: number) {
  requireCode(typeof data === 'string' && data.length > 0 && data.length <= 4 * Math.ceil(limit / 3),
    'Invalid workspace packet.', 409);
  const bytes = Buffer.from(data, 'base64');
  requireCode(bytes.length <= limit && bytes.toString('base64') === data, 'Invalid workspace packet.', 409);
  return bytes;
}

function decodePart(part: Part, index: number, count: number) {
  requireCode(part?.index === index && part.count === count && Number.isSafeInteger(count) && count > 0,
    'Unexpected workspace packet.', 409);
  const bytes = decode(part.data, chunkBytes);
  requireCode(index + 1 === count || bytes.length === chunkBytes, 'Incomplete workspace packet.', 409);
  return bytes;
}

// A file read, listing or review is a bounded JSON response, separate from Git's streamed pack.
export async function readWorkspaceResult<T>(first: Part, read: (index: number) => Promise<Part>): Promise<T> {
  const maxBytes = 2 * 1024 * 1024;
  const count = first.count;
  requireCode(count > 1 && count <= Math.ceil(maxBytes / chunkBytes), 'Invalid workspace reply.', 409);
  const parts = [decodePart(first, 0, count)];
  for (let index = 1; index < count; index++) parts.push(decodePart(await read(index), index, count));
  const result = Buffer.concat(parts);
  requireCode(result.length <= maxBytes, 'Invalid workspace reply.', 409);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result)) as T;
  } catch {
    throw new CodeError(409, 'Invalid workspace reply.');
  }
}

/** Older agents answer the first request with one base64 string. Never downgrade mid-transfer. */
export async function* publicationChunks(read: (request: Request) => Promise<Part | string>, signal?: AbortSignal) {
  const transfer = randomUUID();
  let count = 1;
  for (let index = 0; index < count; index++) {
    signal?.throwIfAborted();
    const part = await read({ transfer, index });
    signal?.throwIfAborted();
    if (typeof part === 'string') {
      requireCode(index === 0, 'Interrupted local export.', 409);
      yield decode(part, 4 * 1024 * 1024);
      return;
    }
    if (index === 0) count = part?.count;
    yield decodePart(part, index, count);
  }
}
