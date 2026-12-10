import { setTimeout as wait } from 'node:timers/promises';
import { z } from 'zod';
import { trimTrailingSlashes } from '../../../../../shared/utils/trimSlashes.js';

const sandId = z.string().regex(/^[1-9][0-9]{0,18}$/).refine(value => (
  value.length < 19 || value <= '9223372036854775807'
));
const created = z.object({ id: sandId });
const errorBody = z.object({
  code: z.string().optional(),
  details: z.object({ generation_id: sandId.optional() }).optional(),
});
const result = z.object({
  id: sandId,
  status: z.enum(['queued', 'processing', 'succeeded', 'failed', 'canceled']),
  output: z.object({ videoUrl: z.url({ protocol: /^https$/ }).nullable() }).nullable(),
  error: z.object({ code: z.string() }).nullable(),
});
type SandResult = z.infer<typeof result>;

export class SandApiError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super('Sand AI rejected the video request.');
  }
}

function preserveAssetIds(key: string, value: unknown, context?: { source?: string }): unknown {
  if (key !== 'id' || typeof value !== 'number') return value;
  return context?.source ?? (Number.isSafeInteger(value) ? String(value) : undefined);
}

export class SandVideoApi {
  private readonly base: string;

  constructor(baseUrl: string, private readonly key: string) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new Error('Invalid Sand AI API URL.');
    }
    // Generation and asset uploads use different versions of the native API.
    url.pathname = trimTrailingSlashes(url.pathname).replace(/\/v2$/, '');
    this.base = trimTrailingSlashes(url.href);
  }

  async uploadImage(file: Blob, filename: string, signal: AbortSignal): Promise<string> {
    const body = new FormData();
    body.set('file', file, filename);
    const response = await this.request('/v1/assets', signal, body);
    if (!response.ok) throw await this.rejection(response);
    return created.parse(JSON.parse(await response.text(), preserveAssetIds)).id;
  }

  async createGeneration(body: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    const response = await this.request('/v2/generations', signal, body);
    if (response.ok) return created.parse(await response.json()).id;
    const failure = errorBody.safeParse(await response.json().catch(() => undefined));
    const bodyError = failure.data;
    const knownId = bodyError?.details?.generation_id;
    if (knownId) return knownId;
    throw new SandApiError(response.status, bodyError?.code);
  }

  async waitForGeneration(id: string, signal: AbortSignal): Promise<SandResult> {
    let delayMs = 10_000;
    while (true) {
      await wait(delayMs + Math.random() * 2500, undefined, { signal });
      try {
        const generation = await this.getGeneration(id, signal);
        if (generation.status !== 'queued' && generation.status !== 'processing') return generation;
        delayMs = 10_000;
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof TypeError) && !(error instanceof SandApiError && [429, 500, 503].includes(error.status))) {
          throw error;
        }
        delayMs = Math.min(delayMs * 2, 60_000);
      }
    }
  }

  private async getGeneration(id: string, signal: AbortSignal): Promise<SandResult> {
    const response = await this.request('/v2/generations/' + sandId.parse(id), signal);
    if (!response.ok) throw await this.rejection(response);
    const generation = result.parse(await response.json());
    if (generation.id !== id) throw new Error('Sand AI returned a different generation.');
    return generation;
  }

  private async rejection(response: Response): Promise<SandApiError> {
    const failure = errorBody.safeParse(await response.json().catch(() => undefined));
    return new SandApiError(response.status, failure.data?.code);
  }

  private request(path: string, signal: AbortSignal, payload?: FormData | Record<string, unknown>) {
    const multipart = payload instanceof FormData;
    return fetch(this.base + path, {
      method: payload ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + this.key,
        Accept: 'application/json',
        ...(payload && !multipart && { 'Content-Type': 'application/json' }),
      },
      body: multipart ? payload : payload && JSON.stringify(payload),
      redirect: 'error',
      signal,
    });
  }
}
