import sharp from 'sharp';
import { liveVideoJpeg } from '../../../../../../../shared/utils/voice/LiveVideoJpeg.js';

/** Bound work before decoding, and keep at most one ephemeral frame in flight. */
export class OpenAILiveVideoInput {
  private decoding = false;

  constructor(
    private readonly send: (frame: { width: number; height: number; data: Uint8Array }) => Promise<void>,
    private readonly isActive: () => boolean
  ) {}

  async append(jpeg: string): Promise<void> {
    if (this.decoding || !this.isActive() || !liveVideoJpeg.safeParse(jpeg).success)
      return;

    this.decoding = true;
    try {
      const image = sharp(Buffer.from(jpeg, 'base64'), { limitInputPixels: 1920 * 1080 });
      const { format, width, height } = await image.metadata();
      if (format !== 'jpeg' || !width || !height)
        return;

      // I420 uses one chroma sample for each 2x2 block.
      const scale = Math.min(1, 640 / Math.max(width, height));
      const even = (size: number) => Math.max(2, 2 * Math.floor(size * scale / 2));
      const frame = await image.resize(even(width), even(height), { fit: 'fill' })
        .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });

      if (this.isActive())
        await this.send({ width: frame.info.width, height: frame.info.height, data: frame.data });
    } catch {
      // A bad camera frame must never interrupt the audio or leak image data into logs.
    } finally {
      this.decoding = false;
    }
  }
}
