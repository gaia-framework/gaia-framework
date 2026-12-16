import { createHash } from 'node:crypto';
import { z } from 'zod';
import { tracker } from '../../proactive-intelligence/domain/continuity/Tracking.js';
import {
  SourceError,
  responseError,
} from '../../proactive-intelligence/infrastructure/connected/SourceChecks.js';

const registry = 'https://registry.npmjs.org/';
const maxMetadata = 1_048_576;
const maxArchive = 32 * 1_048_576;
const incomplete = () => new SourceError('incomplete');
const pending = (detail: string) => ({ done: false as const, detail });
const publication = z.looseObject({
  name: z.string(),
  version: z.string(),
  dist: z.object({ tarball: z.string(), integrity: z.string().max(100) }),
});
const digestBytes = new Map([
  ['sha256', 32],
  ['sha384', 48],
  ['sha512', 64],
]);

// Buffer's decoder tolerates invalid punctuation and surplus padding. Require a canonical digest.
function algorithm(integrity: string) {
  const [name, encoded, ...extra] = integrity.split('-');
  if (!digestBytes.has(name) || !encoded || extra.length) return;
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length === digestBytes.get(name) && bytes.toString('base64') === encoded) return name;
}

function packageRequest(label: string) {
  if (label.length > 240 || /[\r\n]/.test(label)) return;
  const parts = label.split(' ');
  const [kind, coordinate, pin] = parts;
  if (kind === 'artifact') {
    if (parts.length !== 3 || algorithm(pin) !== 'sha512') return;
  } else if (kind !== 'npm' || parts.length !== 2) return;
  return { coordinate, pin };
}

function target(label: string) {
  const parsed = packageRequest(label);
  if (!parsed) return;
  const { coordinate, pin } = parsed;
  const pkg = tracker('npm ' + coordinate);
  if (pkg?.kind !== 'npm' || pkg.name.length > 214) return;
  const identifiers = pkg.version.replace('-', '.').split('.');
  if (identifiers.some((part) => !part || /^0[0-9]+$/.test(part))) return;
  const filename = pkg.name.slice(pkg.name.lastIndexOf('/') + 1) + '-' + pkg.version + '.tgz';
  return {
    ...pkg,
    pin,
    metadata: registry + encodeURIComponent(pkg.name) + '/' + encodeURIComponent(pkg.version),
    tarball: registry + pkg.name + '/-/' + filename,
  };
}

export function validPackageEvidence(label: string): boolean {
  return !!target(label);
}

async function request(url: string, signal: AbortSignal, accept: string) {
  signal.throwIfAborted();
  const response = await fetch(url, {
    signal,
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    headers: { Accept: accept, 'Accept-Encoding': 'identity' },
  });
  if (response.status === 200 && !response.redirected && (!response.url || response.url === url)) {
    return response;
  }
  await response.body?.cancel().catch(() => undefined);
  if (response.status === 404) return;
  throw responseError(response);
}

function declaredSize(response: Response, limit: number) {
  const encoding = response.headers.get('content-encoding');
  if (encoding && encoding.toLowerCase() !== 'identity') throw incomplete();
  const raw = response.headers.get('content-length');
  if (raw === null) return;
  if (!/^[0-9]+$/.test(raw) || Number(raw) > limit || Number(raw) < 1) throw incomplete();
  return Number(raw);
}

async function consume(
  response: Response,
  signal: AbortSignal,
  limit: number,
  update: (chunk: Uint8Array) => void,
) {
  const reader = response.body?.getReader();
  if (!reader) throw incomplete();
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', cancel, { once: true });
  let count = 0;
  try {
    const length = declaredSize(response, limit);
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      count += value.byteLength;
      if (count > (length ?? limit)) throw incomplete();
      update(value);
    }
    if (!count || (length !== undefined && count !== length)) throw incomplete();
    return count;
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

export async function registryDocument(path:string,signal:AbortSignal):Promise<unknown>{
  if(!path.startsWith('-/') || path.includes('..') || /[?#\\]/.test(path))throw incomplete();
  const response=await request(registry+path,signal,'application/json');
  if(!response)return;
  return parseDocument(response,signal);
}
async function metadata(response: Response, signal: AbortSignal) {
  return publication.parse(await parseDocument(response,signal));
}
async function parseDocument(response: Response, signal: AbortSignal):Promise<unknown> {
  const data = Buffer.alloc(maxMetadata);
  let used = 0;
  await consume(response, signal, data.length, (chunk) => {
    data.set(chunk, used);
    used += chunk.byteLength;
  });
  try {
    return JSON.parse(data.toString('utf8', 0, used));
  } catch {
    throw incomplete();
  }
}

async function verify(label: string, signal: AbortSignal) {
  const expected = target(label);
  if (!expected) throw incomplete();
  const manifest = await request(expected.metadata, signal, 'application/json');
  if (!manifest) return pending('This exact package version is not listed on public npm.');
  const published = await metadata(manifest, signal);
  const { name, version, dist } = published;
  if (name !== expected.name || version !== expected.version || dist.tarball !== expected.tarball)
    throw incomplete();
  const hash = algorithm(dist.integrity);
  if (!hash) throw incomplete();
  if (expected.pin && expected.pin !== dist.integrity)
    return pending('The registry digest differs from the requested pin.');

  // Fetch only the URL constructed from the validated coordinate. Never unpack or execute registry data.
  const file = await request(expected.tarball, signal, 'application/octet-stream');
  if (!file) return pending('The registry has metadata but the exact tarball is unavailable.');
  return verifyArchive(file, hash, published, signal);
}

async function verifyArchive(
  file: Response,
  hash: string,
  published: z.infer<typeof publication>,
  signal: AbortSignal,
) {
  const { dist } = published;
  const digest = createHash(hash);
  const header = Buffer.alloc(3);
  let offset = 0;
  const size = await consume(file, signal, maxArchive, (chunk) => {
    const part = chunk.subarray(0, header.length - offset);
    header.set(part, offset);
    offset += part.byteLength;
    digest.update(chunk);
  });
  if (size < 18 || header.readUIntBE(0, 3) !== 0x1f8b08)
    return pending('The tarball lacks a valid gzip header.');
  if (hash + '-' + digest.digest('base64') !== dist.integrity)
    return pending('The downloaded bytes do not match npm integrity metadata.');
  return {
    done: true as const,
    published,
    detail:
      'Verified ' +
      size +
      ' tarball bytes against ' +
      dist.integrity +
      '. No installation or build performed.',
  };
}

// Metadata stays inside the verifier. Only explicit, validated lockfile fields may leave preparation.
export async function verifiedPublication(label: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  try {
    const result = await verify(label, deadline);
    deadline.throwIfAborted();
    return result;
  } catch (error) {
    signal.throwIfAborted();
    if (deadline.aborted) throw new SourceError('timeout');
    if (error instanceof SourceError) throw error;
    throw new SourceError('unavailable');
  }
}

export async function packageEvidence(label: string, signal: AbortSignal) {
  const { done, detail } = await verifiedPublication(label, signal);
  return { done, detail };
}
