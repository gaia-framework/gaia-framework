import type { ChatContentItem } from '../types';

const MAX_INTEGRATION_DOWNLOAD_BYTES = 10 * 1024 * 1024;

export interface IntegrationDownloadReference {
  provider: 'google' | 'microsoft';
  id: string;
}

export interface IntegrationDownloadAction extends IntegrationDownloadReference {
  label: string;
}

function relativeDownloadReference(path?: string): IntegrationDownloadReference | undefined {
  const match = path?.match(/^\/integrations\/(google|microsoft)\/downloads\/([A-Za-z0-9_-]{32})$/);
  if (!match || match[0] !== path) return undefined;

  return { provider: match[1] as IntegrationDownloadReference['provider'], id: match[2] };
}

/** Absolute references must match the configured API endpoint exactly, without URL rewriting. */
export function integrationDownloadReference(
  href?: string,
  apiEndpoint?: string
): IntegrationDownloadReference | undefined {
  const relative = relativeDownloadReference(href);
  if (relative || !href || !apiEndpoint) return relative;

  try {
    const endpoint = new URL(apiEndpoint);
    const url = new URL(href);
    let end = endpoint.pathname.length;
    while (end > 0 && endpoint.pathname[end - 1] === '/') end--;
    const prefix = endpoint.pathname.slice(0, end);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== endpoint.origin
      || url.username || url.password || url.search || url.hash || !url.pathname.startsWith(`${prefix}/integrations/`)) return;

    const path = url.pathname.slice(prefix.length);
    if (href !== `${endpoint.origin}${prefix}${path}`) return;

    return relativeDownloadReference(path);
  } catch {
    return undefined;
  }
}

/** Recognize complete server references, never a path embedded in a foreign URL. */
export function integrationDownloadReferencesInText(text: string): IntegrationDownloadReference[] {
  const references = new Map<string, IntegrationDownloadReference>();

  for (const token of text.split(/\s+/u)) {
    const quoted = token.length > 1 && ['`', '"', "'"].includes(token[0]) && token.at(-1) === token[0];
    const path = quoted ? token.slice(1, -1) : token;
    const reference = relativeDownloadReference(path);

    if (reference) references.set(`${reference.provider}:${reference.id}`, reference);
  }

  return [...references.values()];
}

function downloadLabel(reference: IntegrationDownloadReference): string {
  return `Download ${reference.provider === 'google' ? 'Google' : 'Microsoft'} file`;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function receiptDownload(item: ChatContentItem): IntegrationDownloadAction | undefined {
  if (item.type !== 'tool_invocation' || item.status !== 'completed') return;

  const result = record(record(item.displayResult)?.value);
  const download = record(result?.download);
  if (result?.status !== 'download_ready' || typeof download?.url !== 'string') return;

  const reference = integrationDownloadReference(download.url);
  if (!reference || download.id !== reference.id) return;

  return {
    ...reference, label: typeof download.name === 'string' && download.name
      ? `Download ${download.name.slice(0, 200)}` : downloadLabel(reference)
  };
}

function addTextDownloads(
  text: string,
  endpoint: string,
  actions: Map<string, IntegrationDownloadAction>,
  linked: Set<string>,
): void {
  for (const match of text.matchAll(/(?<!!)\[([^\]\r\n]{0,500})\]\((\S{1,2048}?)(?:\s+["'][^"'\r\n]{0,500}["'])?\)/gu)) {
    const reference = integrationDownloadReference(match[2], endpoint);

    if (!reference) continue;

    const key = `${reference.provider}:${reference.id}`;
    linked.add(key);
    actions.set(key, { ...reference, label: match[1] || downloadLabel(reference) });
  }

  for (const reference of integrationDownloadReferencesInText(text)) {
    const key = `${reference.provider}:${reference.id}`;

    if (!actions.has(key)) actions.set(key, { ...reference, label: downloadLabel(reference) });
  }
}

/** Keep one stable action per file across Markdown, prose and canonical tool receipts. */
export function integrationDownloadActions(content: ChatContentItem[], endpoint: string): IntegrationDownloadAction[] {
  const actions = new Map<string, IntegrationDownloadAction>();
  const linked = new Set<string>();

  for (const item of content) {
    if (item.type === 'text') addTextDownloads(item.text ?? '', endpoint, actions, linked);

    const receipt = receiptDownload(item);

    if (receipt && !linked.has(`${receipt.provider}:${receipt.id}`)) {
      actions.set(`${receipt.provider}:${receipt.id}`, receipt);
    }
  }

  return [...actions.values()];
}

function downloadFileName(disposition: string | null, fallbackName: string): string {
  const encoded = disposition?.match(/(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;]*)/i)?.[1];
  const plain = disposition?.match(/(?:^|;)\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/i);
  let name = plain?.[1]?.replace(/\\(.)/g, '$1') ?? plain?.[2] ?? '';

  if (encoded) {
    try {
      name = decodeURIComponent(encoded.trim());
    } catch {
      // Use the plain filename or a neutral fallback.
    }
  }

  name = (name.split(/[\\/]/).pop() ?? '')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/[\p{Cc}\p{Cf}]/gu, '_')
    .trim();
  let end = name.length;
  while (end > 0 && (name[end - 1] === '.' || name[end - 1] === ' ')) end--;
  name = name.slice(0, end);

  if (!name || name === '.' || name === '..') return fallbackName;

  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) name = `_${name}`;
  if (name.length <= 200) return name;

  const extension = /\.[A-Za-z0-9]{1,11}$/u.exec(name)?.[0] ?? '';

  return name.slice(0, 200 - extension.length) + extension;
}

export async function readIntegrationDownload(
  response: Response,
  signal: AbortSignal,
  fallbackName = 'integration-download.bin'
): Promise<{ blob: Blob; fileName: string }> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Download unavailable');

  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;

  try {
    signal.throwIfAborted();
    if (!response.ok || response.redirected) throw new Error('Download unavailable');

    if (Number(response.headers.get('content-length')) > MAX_INTEGRATION_DOWNLOAD_BYTES) {
      throw new Error('Download exceeds limit');
    }

    for (; ;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();

      if (done) break;

      length += value.byteLength;
      if (length > MAX_INTEGRATION_DOWNLOAD_BYTES) throw new Error('Download exceeds limit');

      chunks.push(new Uint8Array(value));
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }

  return {
    blob: new Blob(chunks, { type: 'application/octet-stream' }),
    fileName: downloadFileName(response.headers.get('content-disposition'), fallbackName),
  };
}

/** Retain bytes briefly for the browser, with an explicit disposer for component teardown. */
export function saveIntegrationDownload(blob: Blob, fileName: string): () => void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  let released = false;
  let timer: number | undefined;

  const release = () => {
    if (released) return;

    released = true;
    window.clearTimeout(timer);
    URL.revokeObjectURL(url);
  };

  try {
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    timer = window.setTimeout(release, 30_000);

    return release;
  } catch (error) {
    release();
    throw error;
  } finally {
    link.remove();
  }
}
