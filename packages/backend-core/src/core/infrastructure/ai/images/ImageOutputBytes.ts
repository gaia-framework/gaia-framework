import sharp, { type Metadata, type Sharp } from 'sharp';
import type { ImageEditBytes } from '../../../domain/ports/ai/images/ImageEditingProvider.js';
import { hasPngAnimation } from '../../services/media/PngAnimation.js';

export const imageMimeTypes = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' } as const;

const maxImageBytes = 20_000_000;
const defaultResponseBytes = 64_000_000;
const maxResponseMetadataBytes = 64 * 1024;

/** Decode every pixel to reject corrupt/truncated images, but preserve the provider's encoded bytes and metadata. */
export async function decodeImageOutput(encoded: string | undefined, format: keyof typeof imageMimeTypes, invalid: () => Error): Promise<ImageEditBytes> {
  if (!encoded || encoded.length > 28_000_000 || encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw invalid();
  }

  const data = Buffer.from(encoded, 'base64');

  if (data.toString('base64') !== encoded) {
    throw invalid();
  }

  return validateImageOutputBytes(data, format, invalid);
}

export async function validateImageOutputBytes(data: Buffer, format: keyof typeof imageMimeTypes,
  invalid: () => Error, maxStaticPixels = 16_000_000): Promise<ImageEditBytes> {
  if (!data.length || data.length > maxImageBytes) throw invalid();
  try {
    const animated = format === 'gif';
    const decoder = sharp(data, {
      animated,
      limitInputPixels: animated ? 64_000_000 : maxStaticPixels,
      failOn: 'warning',
    });
    const metadata = await decoder.metadata();

    if (metadata.format !== format || !metadata.width || !metadata.height) {
      throw invalid();
    }

    if (animated) {
      await validateAnimation(decoder, metadata, invalid);
    } else {
      if ((metadata.pages ?? 1) !== 1 || (format === 'png' && hasPngAnimation(data))) {
        throw invalid();
      }

      await decoder.stats();
    }

    return { data, mimeType: imageMimeTypes[format] };
  } catch {
    throw invalid();
  }
}

async function validateAnimation(decoder: Sharp, metadata: Metadata, invalid: () => Error): Promise<void> {
  const pages = metadata.pages ?? 1;
  const pageHeight = metadata.pageHeight;
  const width = metadata.width;

  if (!width || !pageHeight || pages < 2 || pages > 16 || metadata.height !== pageHeight * pages) {
    throw invalid();
  }

  const framePixels = width * pageHeight;

  if (framePixels > 16_000_000 || framePixels * pages > 64_000_000) {
    throw invalid();
  }

  const decoded = await decoder.raw().toBuffer({ resolveWithObject: true });
  const expectedLength = decoded.info.width * decoded.info.height * decoded.info.channels;

  if (decoded.info.width !== width || decoded.info.height !== metadata.height || decoded.data.length !== expectedLength) {
    throw invalid();
  }
}

/** Opt in only for endpoints returning the requested batch as one base64 JSON response. */
export function boundedImageFetch(invalid: () => Error, upstream: typeof fetch = fetch, batchCount?: number): typeof fetch {
  if (batchCount !== undefined && (!Number.isInteger(batchCount) || batchCount < 1 || batchCount > 10)) {
    throw invalid();
  }

  // Each image is padded independently. Reserve a fixed allowance for the JSON envelope and metadata.
  const batchBytes = batchCount === undefined ? defaultResponseBytes :
    batchCount * 4 * Math.ceil(maxImageBytes / 3) + maxResponseMetadataBytes;

  return async (input, init) => {
    const response = await upstream(input, init);
    if (!response.body) return response;
    const limit = response.ok ? batchBytes : Math.min(defaultResponseBytes, batchBytes);
    let bytes = 0;
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.length;
        if (bytes > limit) throw invalid();
        controller.enqueue(chunk);
      },
    }), { signal: init?.signal ?? undefined });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}
