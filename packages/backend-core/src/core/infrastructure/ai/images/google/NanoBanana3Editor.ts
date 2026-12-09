import type { ConfigService } from '@gaia-framework/config';
import sharp from 'sharp';
import { ImageEditingError, type ImageEditModelInfo } from '../../../../domain/models/images/ImageEditing.js';
import type { ImageEditingProvider } from '../../../../domain/ports/ai/images/ImageEditingProvider.js';
import { createGoogleGenAiClient, type GoogleGenAiProvider } from '../../google/GoogleGenAiConnection.js';
import { googleImageConnection } from './GoogleImageConnection.js';
import { nanoBanana3Input, requestNanoBanana3Image } from './NanoBanana3.js';

export class NanoBanana3Editor implements ImageEditingProvider {
  private readonly connection;
  private readonly client;

  constructor(config: ConfigService, private readonly route: GoogleGenAiProvider) {
    this.connection = googleImageConnection(config, route);
    this.client = createGoogleGenAiClient(this.connection);
  }

  getModels(): ImageEditModelInfo[] {
    if (this.connection.kind === 'vertex' && this.connection.location !== 'global') return [];
    return [{
      id: this.route + '/nano-banana-3',
      provider: this.route,
      displayName: 'Nano Banana 3 (' + (this.route === 'google' ? 'Google AI' : 'Vertex AI') + ')',
      sizes: ['auto'],
      sizeBehavior: 'dimensions',
      inputFormats: ['image/png', 'image/jpeg', 'image/webp'],
      maxInputImages: 1,
      maxOutputImages: 1,
      supportsMask: true,
    }];
  }

  async editImages(input: Parameters<ImageEditingProvider['editImages']>[0]) {
    input.abortSignal.throwIfAborted();
    if (!this.getModels().some(model => model.id === input.model) || input.images.length !== 1 ||
        input.numberOfImages !== 1 || input.size !== 'auto') {
      throw new ImageEditingError('image_edit_invalid_request', 'Choose one source image and automatic sizing for Nano Banana 3 editing.');
    }

    const source = input.images[0];
    const references = [nanoBanana3Input(source)];
    let selection: { base: Buffer; mask: Buffer; width: number; height: number } | undefined;
    if (input.mask) {
      const decoder = sharp(source.data);
      const { autoOrient: { width, height } } = await decoder.metadata();
      if (width * height < 512 ** 2 || width * height > 2048 ** 2 ||
          Math.max(width, height) > 8 * Math.min(width, height)) {
        throw new ImageEditingError('image_edit_input_limit', 'The painted source must contain 0.26 to 4.19 megapixels with an aspect ratio up to 8:1.');
      }
      const base = await decoder.autoOrient().png().toBuffer();
      const maskDecoder = sharp(input.mask.data, { limitInputPixels: width * height });
      const maskSize = await maskDecoder.metadata();
      if (maskSize.width !== width || maskSize.height !== height) {
        throw new ImageEditingError('image_edit_invalid_mask', 'The selection dimensions must match the source.');
      }
      const binary = await maskDecoder.greyscale().threshold(128).png().toBuffer();
      if ((await sharp(binary).stats()).channels[0].max === 0) {
        throw new ImageEditingError('image_edit_invalid_mask', 'Paint a solid area to edit.');
      }
      selection = { base, mask: binary, width, height };
      references[0] = nanoBanana3Input({ mimeType: 'image/png', data: base }, 'base_image');
      references.push(nanoBanana3Input({ mimeType: 'image/png', data: binary }, 'mask'));
    }

    const image = await requestNanoBanana3Image(this.client, input, references);
    const generated = Buffer.from(image.data, 'base64');
    if (!selection) return [{ data: generated, mimeType: image.mimeType }];

    // A generated PNG may shift original colors outside the mask even when its dimensions match.
    const { base, mask, width, height } = selection;
    const decoder = sharp(generated, { limitInputPixels: width * height });
    const meta = await decoder.metadata();
    if (meta.width !== width || meta.height !== height) {
      throw new Error('The returned edit does not match the selected source dimensions.');
    }
    const [pixels, edited, selected] = await Promise.all([
      sharp(base).toColourspace('srgb').ensureAlpha().raw().toBuffer(),
      decoder.toColourspace('srgb').ensureAlpha().raw().toBuffer(),
      sharp(mask).greyscale().raw().toBuffer(),
    ]);
    input.abortSignal.throwIfAborted();
    for (let i = 0; i < selected.length; i++) {
      if (selected[i]) pixels.writeUInt32LE(edited.readUInt32LE(i * 4), i * 4);
    }
    const data = await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer();
    return [{ data, mimeType: 'image/png' }];
  }
}
