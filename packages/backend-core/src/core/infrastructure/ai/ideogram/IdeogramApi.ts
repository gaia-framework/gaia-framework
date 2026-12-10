import type { ConfigService } from '@gaia-framework/config';
import { setTimeout as delay } from 'node:timers/promises';
import { trimTrailingSlashes } from '../../../../shared/utils/trimSlashes.js';
import type { ImageEditBytes } from '../../../domain/ports/ai/images/ImageEditingProvider.js';

type Section = 'images' | 'videos';

export class IdeogramError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export function ideogramConnection(config: ConfigService, section: Section) {
  const prefix = 'ai.' + section + '.providers.ideogram';
  const key = config.getOptionalString(prefix + '.apiKey')?.trim();
  if (!key || !config.getOptionalBoolean(prefix + '.enabled')) return;
  const base = config.getOptionalString(prefix + '.apiUrl') ?? 'https://api.ideogram.ai';
  return new IdeogramApi(base, key);
}

export class IdeogramApi {
  private readonly root: string;

  constructor(base: string, private readonly key: string) {
    const url = new URL(base);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new Error('Invalid Ideogram API URL.');
    }
    const root = trimTrailingSlashes(url.href);
    this.root = root.endsWith('/v2') ? root : root + '/v2';
  }

  async request(path: string, signal: AbortSignal, payload?: FormData | Record<string, unknown>) {
    const headers: Record<string, string> = { 'Api-Key': this.key };
    const multipart = payload instanceof FormData;
    if (payload && !multipart) headers['Content-Type'] = 'application/json';

    const response = await fetch(this.root + path, {
      method: payload ? 'POST' : 'GET',
      headers,
      body: multipart ? payload : payload && JSON.stringify(payload),
      signal,
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new IdeogramError(response.status, response.status === 402
        ? 'Ideogram reported insufficient credit or account entitlement.'
        : 'Ideogram rejected the request (HTTP ' + response.status + ').');
    }
    return response.json();
  }

  static responseObject(value: unknown): Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new IdeogramError(502, 'Ideogram returned an invalid response.');
    }
    return value as Record<string, unknown>;
  }

  async waitForVideo(id: string, signal: AbortSignal): Promise<unknown> {
    // Polls are safe to repeat. A submission is never automatically repeated.
    while (true) {
      await delay(5000, undefined, { signal });
      try {
        const result = IdeogramApi.responseObject(await this.request('/generations/' + encodeURIComponent(id), signal));
        if (result.status === 'completed') return result;
        const status = String(result.status ?? '').toLowerCase();
        if (['failed', 'failure', 'error', 'cancelled', 'canceled', 'rejected'].includes(status)) {
          throw new IdeogramError(502, 'Ideogram reported a failed video generation.');
        }
      } catch (error) {
        if (!(error instanceof IdeogramError) || ![429, 503, 504].includes(error.status)) throw error;
      }
    }
  }
}

export function addIdeogramFile(form: FormData, field: string, image: ImageEditBytes) {
  const suffix = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[image.mimeType];
  if (!suffix) throw new IdeogramError(415, 'Use PNG, JPEG, or WebP with Ideogram.');
  form.append(field, new Blob([Uint8Array.from(image.data)], { type: image.mimeType }), field + '.' + suffix);
}

export function ideogramForm(fields: Record<string, string | number | boolean>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, String(value));
  return form;
}

export function mediaUrls(result: unknown, count: number): string[] {
  const parsed = IdeogramApi.responseObject(result);
  if (!Array.isArray(parsed.data) || parsed.data.length !== count || parsed.data.some(item =>
    typeof item?.url !== 'string' || !item.url.startsWith('https://') || item.is_image_safe === false || item.is_video_safe === false)) {
    throw new IdeogramError(502, 'Ideogram did not return the requested media.');
  }
  return parsed.data.map(item => item.url!);
}
