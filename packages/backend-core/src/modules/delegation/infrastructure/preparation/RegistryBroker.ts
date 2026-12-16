import {
  responseError,
  SourceError,
} from '../../../proactive-intelligence/infrastructure/connected/SourceChecks.js';
import { archiveDigest } from './GraphIntegrity.js';
import { PreparationBlocked } from './ManifestPatch.js';

const origin = 'https://registry.npmjs.org/';
const resource =
  /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)(?:\/-\/([a-z0-9][a-zA-Z0-9._+-]*\.tgz))?$/;
const limit = () =>
  new PreparationBlocked('The public dependency graph exceeds the isolated resolver limits.');

export function registryRequest(path: string) {
  if (!path.startsWith('/') || /[\r\n]/.test(path)) return;
  const match = resource.exec(path.slice(1).replace(/%2f/gi, '/').replace(/^%40/, '@'));
  if (!match || match[1].length > 214) return;
  const [, name, archive] = match;
  if (archive && !archive.startsWith(name.slice(name.lastIndexOf('/') + 1) + '-')) return;
  const url = origin + (archive ? name + '/-/' + archive : encodeURIComponent(name));
  return { url, archive };
}

/** A fresh, anonymous public registry GET for each permitted resource. No arbitrary forwarding. */
export class RegistryBroker {
  constructor(private readonly hashes: Map<string, string>) {}
  private requests = 0;
  private bytes = 0;
  private active = 0;

  async read(path: string, signal: AbortSignal) {
    const request = registryRequest(path);
    if (!request) throw new PreparationBlocked('Only public npm packages are supported for resolution.');
    if (++this.requests > 512 || ++this.active > 64) throw limit();
    try {
      const { url, archive } = request;
      const response = await fetch(url, {
        signal,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        headers: { accept: archive ? 'application/octet-stream' : 'application/json' },
      });
      if (![200, 404].includes(response.status) || response.redirected) {
        await response.body?.cancel().catch(() => undefined);
        throw responseError(response);
      }
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        return { status: 404, data: '' };
      }
      const bytes = await this.readBody(response, signal);
      if (archive) this.hashes.set(url, archiveDigest(bytes));
      return { status: 200, data: bytes.toString('base64') };
    } finally {
      this.active--;
    }
  }

  private async readBody(response: Response, signal: AbortSignal) {
    const reader = response.body?.getReader();
    if (!reader) throw new SourceError('incomplete');
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        signal.throwIfAborted();
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        this.bytes += chunk.value.length;
        if (size > 32 * 1024 * 1024 || this.bytes > 128 * 1024 * 1024) throw limit();
        parts.push(chunk.value);
      }
      return Buffer.concat(parts);
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
}
