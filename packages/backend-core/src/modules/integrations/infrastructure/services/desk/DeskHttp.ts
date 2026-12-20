import { ExternalProviderRejection } from '../../../../../shared/integrations/ExternalProviderRejection.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { createHash } from 'node:crypto';

export const graph = 'https://graph.microsoft.com/v1.0/me';
export const gmail = 'https://gmail.googleapis.com/gmail/v1/users/me';
export const drive = 'https://www.googleapis.com/drive/v3/files';
export const docs = 'https://docs.googleapis.com/v1/documents';
export const people = 'https://people.googleapis.com/v1/people';

const origins = new Set([graph, gmail, drive, docs, people].map(base => new URL(base).origin));

export function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function changed(): never {
  throw new AppError(409, 'The selection changed. Search again and review the new version.');
}

export function unsupported(reason: string): never {
  throw new AppError(422, reason);
}

export function requireVersion(version: string | undefined, current: string) {
  if (!version || version !== current) changed();
}

export function segment(id?: string) {
  if (!id || !/^[\w=+@.~!-]+$/.test(id) || id === '.' || id === '..') changed();

  return encodeURIComponent(id);
}

export class DeskHttp {
  constructor(private readonly token: string) {}

  async json<T>(target: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const url = new URL(target);
    if (!origins.has(url.origin) || url.username || url.password || url.hash) changed();
    const bytes = Buffer.isBuffer(body);
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: 'Bearer ' + this.token,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      body: bytes ? new Uint8Array(body) : JSON.stringify(body),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if ([409, 412].includes(response.status))
        throw new ExternalProviderRejection(409, 'The selected version changed. Review the current version.', 'desk_conflict');
      if ([400, 401, 403, 404, 405, 413, 422, 429].includes(response.status))
        throw new ExternalProviderRejection(response.status, 'The provider refused the operation.', 'desk_rejected');
      throw new AppError(502, 'The connected service did not complete the request.');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    if (response.body) {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 2_000_000) {
          await reader.cancel();
          unsupported('Too much data to review safely. Select a smaller item.');
        }
        chunks.push(Buffer.from(value));
      }
    }

    return (size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}) as T;
  }
}
