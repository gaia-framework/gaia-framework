import sharp from 'sharp';
import { defaultImageEditLimits, ImageEditingError } from '../../../../domain/models/images/ImageEditing.js';
import type { ImageEditBytes } from '../../../../domain/ports/ai/images/ImageEditingProvider.js';

/** OpenAI edits transparent pixels, whereas GAIA's painted masks select edits with white pixels. */
export async function prepareOpenAIMaskedEdit(target: ImageEditBytes, mask: ImageEditBytes, signal: AbortSignal) {
  const decode = (data: Buffer) => sharp(data, { limitInputPixels: defaultImageEditLimits.maxInputPixels, failOn: 'warning' });
  if (mask.mimeType !== 'image/png') throw invalidMask();
  try {
    const { data: alpha, info } = await decode(mask.data).extractChannel(0).negate().raw().toBuffer({ resolveWithObject: true });
    const { width, height } = info;
    const original = await decode(target.data).metadata();
    if (width !== original.autoOrient.width || height !== original.autoOrient.height) throw invalidMask();
    signal.throwIfAborted();
    const alphaMask = await sharp({ create: { width, height, channels: 3, background: 'black' } })
      .joinChannel(alpha, { raw: { width, height, channels: 1 } }).png().toBuffer();
    if (alphaMask.length >= 4_000_000) {
      throw new ImageEditingError('image_edit_invalid_request', 'The selection exceeds the OpenAI 4 MB PNG mask limit.');
    }
    // The multipart mask and first image must be same-format PNGs in the same display orientation.
    const source = original.format === 'png' && (original.orientation ?? 1) === 1
      ? target.data : await decode(target.data).autoOrient().png().toBuffer();
    if (source.length >= 50_000_000) {
      throw new ImageEditingError('image_edit_invalid_request', 'The selected image exceeds the OpenAI 50 MB limit as a PNG.');
    }
    signal.throwIfAborted();
    return { target: { data: source, mimeType: 'image/png' }, mask: alphaMask, width, height };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ImageEditingError) throw error;
    throw invalidMask();
  }
}

function invalidMask() {
  return new ImageEditingError('image_edit_invalid_request', 'The PNG selection must match the first image’s displayed dimensions.');
}
