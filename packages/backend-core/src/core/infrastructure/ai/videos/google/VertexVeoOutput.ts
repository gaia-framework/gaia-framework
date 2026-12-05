import { randomUUID } from 'node:crypto';
import { GoogleAuth } from 'google-auth-library';
import { VideoGenerationFailure } from '../../../../domain/models/videos/VideoGenerationRequest.js';
import { readBoundedResponse } from './omni/OmniVideoProtocol.js';

/** A fresh, server-chosen directory limits delivery to this one rendering request. */
export class VertexVeoOutput {
  private readonly directory = 'gaia/video-output/' + randomUUID() + '/';
  readonly uri: string;

  constructor(private readonly bucket: string) {
    if (!/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(bucket)) {
      throw new VideoGenerationFailure('video_not_configured', 503, 'Invalid Vertex video output bucket.');
    }

    this.uri = 'gs://' + bucket + '/' + this.directory;
  }

  async read(uri: string, limit: number, signal: AbortSignal): Promise<Uint8Array> {
    const suffix = uri.startsWith(this.uri) ? uri.slice(this.uri.length) : '';
    // Google names the result sample_0.mp4 and can nest it under a generated folder.
    if (suffix.length > 1024 || !/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.mp4$/.test(suffix)) {
      throw this.deliveryFailure();
    }

    signal.throwIfAborted();
    const object = encodeURIComponent(this.directory + suffix);
    const url = 'https://storage.googleapis.com/storage/v1/b/' + encodeURIComponent(this.bucket) + '/o/' + object + '?alt=media';
    const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });

    const headers = await auth.getRequestHeaders(url);
    const response = await fetch(url, { headers, signal, redirect: 'error' });
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!response.ok || (type !== 'video/mp4' && type !== 'application/octet-stream')) {
      await response.body?.cancel();
      throw this.deliveryFailure();
    }

    const bytes = await readBoundedResponse(response, limit);
    if (!bytes.length) throw this.deliveryFailure();

    return bytes;
  }

  private deliveryFailure(): VideoGenerationFailure {
    return new VideoGenerationFailure('video_delivery_failed', 502, 'The generated Vertex video could not be retrieved.', true);
  }
}
