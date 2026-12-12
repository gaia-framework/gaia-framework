import { inlineReferenceBytes } from '../../../../../domain/models/videos/VideoGenerationRequest.js';
import type { GenerateVideoParams } from '../../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import { VideoGenerationFailure } from '../../../../../domain/models/videos/VideoGenerationRequest.js';

export const OMNI_NATIVE_MODEL = 'gemini-omni-1.1-flash';
export const OMNI_JSON_LIMIT = 8 * 1024 * 1024;
export const OMNI_VIDEO_LIMIT = 64 * 1024 * 1024;
export const OMNI_DEFAULT_STORAGE_LIMIT = 128 * 1024 * 1024;
// Inline delivery encodes the full video as base64; preserve the decoded limit plus JSON overhead.
export const OMNI_INLINE_JSON_LIMIT = Math.ceil(OMNI_VIDEO_LIMIT / 3) * 4 + OMNI_JSON_LIMIT;

export function omniOutputByteLimit(storageLimit = OMNI_DEFAULT_STORAGE_LIMIT): number {
  if (!Number.isSafeInteger(storageLimit) || storageLimit < 1) {
    throw new VideoGenerationFailure(
      'video_not_configured',
      503,
      'Video generation requires a valid media storage size limit.',
    );
  }

  return Math.min(storageLimit, OMNI_VIDEO_LIMIT);
}

export function buildOmniRequest(params: GenerateVideoParams, model = OMNI_NATIVE_MODEL) {
  const references = params.references ?? [];
  const sources: string[] = [];
  const subjects: string[] = [];
  let index = 0;
  references.forEach((reference, image) => {
    const tag = reference.role === 'firstFrame' ? '<FIRST_FRAME>' : '<LAST_FRAME>';

    if (reference.role === 'reference') {
      subjects.push(`<IMAGE_REF_${index++}>@Image${image + 1}`);
    } else {
      sources.push(`${tag}@Image${image + 1}`);
    }
  });
  const declarations = [
    sources.length ? `[# Sources ${sources.join(' ')}]` : '',
    subjects.length ? `[# References ${subjects.join(' ')}]` : '',
  ]
    .filter(Boolean)
    .join(' ');
  const text = declarations ? `${declarations}\n${params.prompt}` : params.prompt;
  const input = references.length
    ? [
        ...references.map((reference) => ({
          type: 'image' as const,
          data: Buffer.from(inlineReferenceBytes(reference)).toString('base64'),
          mime_type: reference.mimeType,
        })),
        { type: 'text' as const, text },
      ]
    : text;

  return {
    model,
    input,
    background: false,
    store: false,
    stream: false as const,
    response_format: {
      type: 'video' as const,
      aspect_ratio: params.aspectRatio ?? '16:9',
      // Live API rejects URI delivery unless store=true. Keep provider storage disabled.
      resolution: params.resolution ?? '720p',
      delivery: 'inline' as const,
    },
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function extractOmniVideo(value: unknown, expectedModel = OMNI_NATIVE_MODEL): { uri?: string; data?: string } {
  const response = record(value);

  if (response?.status !== 'completed') {
    throw invalidOutput();
  }

  // Google transparently serves Developer API requests for Omni 1.1 using Omni 1.2.
  const upgradedAlias = expectedModel === OMNI_NATIVE_MODEL && response.model === 'gemini-omni-1.2-flash';
  if (response.model !== undefined && response.model !== expectedModel && !upgradedAlias) {
    throw invalidOutput();
  }

  const videos = collectOutputVideos(response);

  if (videos.length !== 1) {
    throw invalidOutput();
  }

  return extractVideoDelivery(videos[0]);
}

function collectOutputVideos(response: Record<string, unknown>): Record<string, unknown>[] {
  const steps = Array.isArray(response.steps) ? response.steps : [];
  const videos = steps.flatMap(collectStepVideos);
  const convenience = record(response.output_video);

  if (!videos.length && convenience) {
    videos.push(convenience);
  }

  return videos;
}

function collectStepVideos(step: unknown): Record<string, unknown>[] {
  const item = record(step);

  if (item?.type !== 'model_output') {
    return [];
  }

  const content = Array.isArray(item.content) ? item.content : [];

  return content
    .map(record)
    .filter((output): output is Record<string, unknown> => output?.type === 'video');
}

function extractVideoDelivery(output: Record<string, unknown>): { uri?: string; data?: string } {
  if (output.mime_type !== 'video/mp4') {
    throw invalidOutput();
  }

  if (typeof output.uri === 'string' && !output.data) {
    return { uri: output.uri };
  }

  if (typeof output.data === 'string' && !output.uri) {
    return { data: output.data };
  }

  throw invalidOutput();
}

function invalidOutput(): VideoGenerationFailure {
  return new VideoGenerationFailure(
    'video_invalid_output',
    502,
    'The video provider returned invalid output.',
    true,
  );
}

export function decodeOmniVideo(data: string, maximumBytes = OMNI_VIDEO_LIMIT): Uint8Array {
  if (
    !data.length ||
    data.length > Math.ceil(maximumBytes / 3) * 4 ||
    data.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
  ) {
    throw new VideoGenerationFailure(
      'video_invalid_output',
      502,
      'The video provider returned invalid output.',
      true,
    );
  }

  const bytes = Buffer.from(data, 'base64');

  if (!bytes.length || bytes.length > maximumBytes || bytes.toString('base64') !== data) {
    throw new VideoGenerationFailure(
      'video_invalid_output',
      502,
      'The video provider returned invalid output.',
      true,
    );
  }

  return bytes;
}

export function validateOmniDeliveryUrl(value: string): URL {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw invalidDelivery();
  }

  const host = url.hostname;

  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443') ||
    !(
      host === 'generativelanguage.googleapis.com' ||
      host === 'storage.googleapis.com' ||
      host.endsWith('.googleusercontent.com')
    )
  ) {
    throw invalidDelivery();
  }

  return url;
}

function invalidDelivery() {
  return new VideoGenerationFailure(
    'video_invalid_output',
    502,
    'The video provider returned invalid delivery data.',
    true,
  );
}

export async function boundedVideoJson(response: Response, limit: number): Promise<Response> {
  const bytes = await readBoundedResponse(response, limit);
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.set('content-length', String(bytes.length));

  return new Response(Buffer.from(bytes), { status: response.status, statusText: response.statusText, headers });
}

export async function readBoundedResponse(response: Response, limit: number): Promise<Uint8Array> {
  const declared = response.headers.get('content-length');

  if (declared && Number(declared) > limit) {
    await response.body?.cancel();

    throw invalidDelivery();
  }

  if (!response.body) {
    throw invalidDelivery();
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;

  try {
    while (true) {
      const next = await reader.read();

      if (next.done) {
        break;
      }

      length += next.value.length;

      if (length > limit) {
        throw invalidDelivery();
      }

      chunks.push(next.value);
    }

    return Buffer.concat(chunks, length);
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
