import { CodeError, requireCode } from '../../../modules/code/domain/Session.js';

// Keep base64 plus signed command metadata inside the default 16 KiB event.
const chunkBytes = 9 * 1024;
export type Part = { index: number; count: number; data: string };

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
