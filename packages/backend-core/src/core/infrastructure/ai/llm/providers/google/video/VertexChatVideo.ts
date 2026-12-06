import { createHash } from 'node:crypto';
import { MediaProcessing, type Content, type HttpOptions, type Part } from '@google/genai';
import { GoogleAuth } from 'google-auth-library';
import type { GoogleGenAiConnection } from '../../../../google/GoogleGenAiConnection.js';
import type { GoogleModelProfile } from '../GoogleConfig.js';

type VertexConnection = Extract<GoogleGenAiConnection, { kind: 'vertex' }>;
const maxInlinePartBytes = 256_000_000;
const maxRequestBytes = 500 * 1024 * 1024;
const maxStoragePartBytes = 2 * 1024 ** 3 - 500 * 1024;

/** GenerateContent and countTokens both send JSON. Measure its uncompressed wire size,
 * including UTF-8 text, tools, instructions, media, schema and the SDK envelope. */
export function boundedVertexChatFetch(fetcher: typeof fetch = globalThis.fetch, limit = maxRequestBytes): typeof fetch {
  return (input, init) => {
    if (typeof init?.body !== 'string' || Buffer.byteLength(init.body) > limit) {
      throw new Error('Vertex AI request exceeds the supported JSON payload limit. Reduce the input or configure a staging bucket for video.');
    }

    return fetcher(input, init);
  };
}

export function vertexChatHttpOptions(options?: HttpOptions): HttpOptions {
  return { ...options, fetch: boundedVertexChatFetch(options?.fetch) };
}

function status(error: unknown): number | undefined {
  return (error as { response?: { status?: number } } | null)?.response?.status;
}

/** The bucket's lifecycle policy expires temporary objects under gaia/video/. */
export class VertexVideoStaging {
  private readonly auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });

  async stage(bucket: string, object: string, data: string, signal: AbortSignal): Promise<void> {
    const bucketUrl = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o`;

    try {
      await this.auth.request({ url: `${bucketUrl}/${encodeURIComponent(object)}`, params: { fields: 'generation' }, signal });
      return;
    } catch (error) {
      if (status(error) !== 404) throw error;
    }

    try {
      await this.auth.request({
        method: 'POST',
        url: `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o`,
        params: { uploadType: 'media', name: object, ifGenerationMatch: '0', fields: 'generation' },
        headers: { 'Content-Type': 'video/mp4' }, data: Buffer.from(data, 'base64'), signal,
      });
    } catch (error) {
      // Another worker created this content-addressed object after our metadata lookup.
      if (status(error) !== 412) throw error;
    }
  }
}

/** Resolves only video bytes already authorized by the GAIA media resolver. */
export class VertexChatVideo {
  constructor(private readonly connection: VertexConnection, private readonly staging = new VertexVideoStaging()) {}

  async dispatch<T>(messages: readonly Content[], profile: GoogleModelProfile, signal: AbortSignal | null | undefined,
    request: (contents: Content[]) => Promise<T>): Promise<T> {
    const parts = messages.flatMap(message => message.parts ?? []);
    const videos = parts.filter(part => part.inlineData?.mimeType === 'video/mp4');
    if (!videos.length) return request([...messages]);
    if (!profile.info.inputModalities?.includes('video')) throw new Error('The selected model cannot inspect video.');
    if (videos.length > 10) throw new Error('Vertex AI accepts up to ten videos per request.');

    const bucket = this.connection.stagingBucket;
    if (!bucket && parts.reduce((size, part) => size + (part.inlineData?.data?.length ?? 0), 0) >= maxRequestBytes) {
      throw new Error('Configure a Vertex AI staging bucket for this video request.');
    }

    const timeout = AbortSignal.timeout(120_000);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const contents: Content[] = [];

    for (const message of messages) {
      const prepared: Part[] = [];

      for (const part of message.parts ?? []) {
        prepared.push(part.inlineData?.mimeType === 'video/mp4' ? await this.videoPart(part, profile, deadline) : part);
      }

      contents.push(message.parts ? { ...message, parts: prepared } : message);
    }

    return request(contents);
  }

  private async videoPart(part: Part, profile: GoogleModelProfile, signal: AbortSignal): Promise<Part> {
    signal.throwIfAborted();
    const blob = part.inlineData!;
    if (!blob.data || !blob.displayName) throw new Error('Video attachment is unavailable.');

    const mediaProcessing = profile.info.supportsAgenticVideo ? MediaProcessing.AGENTIC : MediaProcessing.STATIC;
    const bytes = Buffer.byteLength(blob.data, 'base64');
    const bucket = this.connection.stagingBucket;
    if (!bucket) {
      if (bytes > maxInlinePartBytes) throw new Error('Configure a Vertex AI staging bucket for this video.');

      return { inlineData: { mimeType: 'video/mp4', data: blob.data }, mediaProcessing };
    }
    if (bytes > maxStoragePartBytes) throw new Error('Video exceeds the Vertex AI Cloud Storage input limit.');

    const digest = createHash('sha256').update(JSON.stringify([this.connection.project, this.connection.location, blob.displayName]))
      .update(blob.data).digest('hex');
    const object = `gaia/video/${digest}.mp4`;

    await this.staging.stage(bucket, object, blob.data, signal);

    return { fileData: { mimeType: 'video/mp4', fileUri: `gs://${bucket}/${object}` }, mediaProcessing };
  }
}
