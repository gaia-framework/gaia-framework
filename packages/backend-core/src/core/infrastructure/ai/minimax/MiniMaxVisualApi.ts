import type { ConfigService } from '@gaia-framework/config';
import sharp from 'sharp';
import { z } from 'zod';

export interface MiniMaxConnection {
  apiKey: string;
  base: URL;
}

export function miniMaxConnection(
  config: ConfigService,
  surface: 'images' | 'videos',
): MiniMaxConnection | undefined {
  const prefix = `ai.${surface}.providers.minimax`;
  const apiKey = config.getOptionalString(`${prefix}.apiKey`)?.trim();
  if (!config.getOptionalBoolean(`${prefix}.enabled`) || !apiKey) return undefined;

  const base = new URL(config.getOptionalString(`${prefix}.apiUrl`) || 'https://api.minimax.io/v1');
  if (
    base.protocol !== 'https:' ||
    base.username ||
    base.password ||
    /[?#]/.test(base.href) ||
    !/\/v1\/?$/.test(base.pathname)
  ) {
    throw new Error(
      'MiniMax requires an HTTPS API base ending in /v1 without URL credentials, query or fragment.',
    );
  }

  base.pathname = base.pathname.replace(/\/v1\/?$/, '/');
  return { apiKey, base };
}

export class MiniMaxResponseError extends Error {
  constructor(
    readonly status: number,
    providerCode?: number,
  ) {
    super(
      providerCode === undefined
        ? `MiniMax rejected the request (HTTP ${status}).`
        : `MiniMax rejected the request (provider code ${providerCode}).`,
    );
  }
}

const statusEnvelope = z.object({ base_resp: z.object({ status_code: z.number().int() }) });
const providerStatus = new Map([
  [1002, 429],
  [1004, 401],
  [1008, 402],
  [1026, 422],
  [2013, 400],
  [2049, 401],
]);

type VisualRoute =
  | 'v1/images/generations'
  | 'v1/images/edits'
  | 'v2/video_generation'
  | `v2/query/video_generation/${string}`;

/** Requests are issued once. Polling and CDN downloads never resubmit generation. */
export async function miniMaxJson(
  connection: MiniMaxConnection,
  path: VisualRoute,
  signal: AbortSignal,
  body?: object,
): Promise<unknown> {
  signal.throwIfAborted();

  const response = await fetch(new URL(path, connection.base), {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    signal,
    headers: {
      Authorization: `Bearer ${connection.apiKey}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new MiniMaxResponseError(response.status);
  }

  // Media is delivered separately. These responses contain only task metadata or signed URLs.
  const limit = 256 * 1024;
  if (!response.body) throw new Error('MiniMax returned an empty response.');

  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel();
    throw new Error('MiniMax returned too much metadata.');
  }

  const chunks: Uint8Array[] = [];
  let bytes = 0;

  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > limit) throw new Error('MiniMax returned too much metadata.');
    chunks.push(chunk);
  }

  const payload: unknown = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
  const envelope = statusEnvelope.safeParse(payload);
  if (envelope.success && envelope.data.base_resp.status_code !== 0) {
    const code = envelope.data.base_resp.status_code;
    throw new MiniMaxResponseError(providerStatus.get(code) ?? 502, code);
  }

  return payload;
}

export const miniMaxImageMimeTypes = ['image/png', 'image/jpeg', 'image/webp'] as const;

export async function miniMaxReferenceData(
  data: Uint8Array,
  mimeType: string,
  limits: { minEdge: number; maxEdge: number; maxAspectRatio: number },
): Promise<string> {
  const { width, height, format, pages } = await sharp(data, {
    limitInputPixels: limits.maxEdge ** 2,
  }).metadata();
  const longEdge = Math.max(width ?? 0, height ?? 0);
  const shortEdge = Math.min(width ?? 0, height ?? 0);
  const validFormat =
    miniMaxImageMimeTypes.some(type => type === mimeType) && mimeType === `image/${format}`;

  if (
    !validFormat ||
    (pages ?? 1) !== 1 ||
    shortEdge < limits.minEdge ||
    longEdge > limits.maxEdge ||
    longEdge / shortEdge > limits.maxAspectRatio
  ) {
    throw new Error('Unsupported MiniMax reference image.');
  }

  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return `data:${mimeType};base64,${bytes.toString('base64')}`;
}
