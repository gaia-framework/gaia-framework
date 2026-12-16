import { createHash } from 'node:crypto';
import { SourceError } from '../../proactive-intelligence/infrastructure/connected/SourceChecks.js';

const maximum = 32 * 1024 * 1024;
const stores = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const unavailable = () => new SourceError('incomplete');

async function download(path: string, token: string, signal: AbortSignal) {
  const response = await fetch('https://api.github.com/repos/' + path, {
    signal,
    redirect: 'manual',
    headers: {
      Accept: 'application/octet-stream',
      Authorization: 'Bearer ' + token,
      'User-Agent': 'GAIA-Activity',
    },
  });
  if (response.status !== 302) return response;
  await response.body?.cancel();
  const target = new URL(response.headers.get('location') ?? 'about:blank');
  if (
    target.protocol !== 'https:' ||
    target.username ||
    target.password ||
    target.port ||
    !stores.has(target.hostname)
  )
    throw unavailable();
  // The object store receives its signed URL only. It must never receive the owner's OAuth token.
  return fetch(target, { signal, redirect: 'error', credentials: 'omit' });
}

export async function assetDigest(
  repo: string,
  asset: { id: number; size: number },
  token: string,
  signal: AbortSignal,
) {
  if (
    !/^[\w-]+\/[\w-][\w.-]*$/.test(repo) ||
    asset.size < 1 ||
    asset.size > maximum ||
    !Number.isSafeInteger(asset.id) ||
    asset.id <= 0
  )
    throw unavailable();
  const response = await download(repo + '/releases/assets/' + asset.id, token, signal);
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw unavailable();
  }
  const reader = response.body.getReader();
  const hash = createHash('sha256');
  let received = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      received += chunk.value.byteLength;
      if (received > asset.size) throw unavailable();
      hash.update(chunk.value);
    }
    if (received !== asset.size) throw unavailable();
    return 'sha256:' + hash.digest('hex');
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
