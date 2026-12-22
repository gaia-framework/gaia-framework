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

async function readJson<T>(response: Response, limit: number): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  if (response.body) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        unsupported('Too much data to review safely. Select a smaller item.');
      }
      chunks.push(Buffer.from(value));
    }
  }

  return (size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}) as T;
}

interface ProviderFailure {
  error?: {
    code?: string;
    message?: string;
    details?: { reason?: string }[];
    errors?: { domain?: string; reason?: string }[];
  };
}

const gmailLimits = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'dailyLimitExceeded']);

function gmailReadLimited(url: URL, error: ProviderFailure['error']) {
  const reasons = error?.errors;

  return url.origin === new URL(gmail).origin && Array.isArray(reasons) && reasons.length > 0
    && reasons.every(item => item?.domain === 'usageLimits' && gmailLimits.has(item.reason ?? ''));
}

async function checkReadFailure(url: URL, response: Response) {
  // Never pass through provider text, URLs or identifiers.
  const failure = await readJson<ProviderFailure>(response, 16_384).catch(() => undefined);
  const error = failure?.error;
  // Gmail also uses 403 for quota limits. Preserve schedules only for unambiguous throttling.
  if (response.status === 403 && gmailReadLimited(url, error))
    throw new ExternalProviderRejection(429, 'The provider refused the operation.', 'desk_rejected');
  if (response.status === 403 && Array.isArray(error?.details)
    && error.details.some(item => item?.reason === 'SERVICE_DISABLED')) {
    if (url.origin === new URL(people).origin)
      throw new ExternalProviderRejection(403,
        'Ask your GAIA administrator to enable the People API in Google Cloud, then try again.',
        'desk_google_people_disabled');
    if (url.origin === new URL(docs).origin)
      throw new ExternalProviderRejection(403,
        'Ask your GAIA administrator to enable the Google Docs API in Google Cloud, then try again.',
        'desk_google_docs_disabled');
  }
  if (response.status === 400 && url.href.startsWith(graph + '/drive/') && error?.code === 'BadRequest'
    && typeof error.message === 'string' && error.message.toLowerCase().includes('tenant does not have a spo license'))
    throw new ExternalProviderRejection(400,
      'Choose a Microsoft account with OneDrive access or ask your administrator for a SharePoint Online license.',
      'desk_onedrive_license_required');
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
    if (response.ok) return readJson<T>(response, 2_000_000);
    if (method === 'GET' && [400, 403].includes(response.status)) await checkReadFailure(url, response);
    else await response.body?.cancel();

    if ([409, 412].includes(response.status))
      throw new ExternalProviderRejection(409, 'The selected version changed. Review the current version.', 'desk_conflict');
    if ([400, 401, 403, 404, 405, 413, 422, 429].includes(response.status))
      throw new ExternalProviderRejection(response.status, 'The provider refused the operation.', 'desk_rejected');
    throw new AppError(502, 'The connected service did not complete the request.');
  }
}
