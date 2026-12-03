import { Jimp, JimpMime } from "jimp";
import { inject, injectable } from 'inversify';
import { ImageUtilityService } from './ImageUtilityService.js';
import type { RemoteMediaFetcher } from '../../../domain/ports/services/media/RemoteMediaFetcher.js';
import type { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../di/types.js';

/**
 * Service for handling image processing tasks.
 * 
 * @class ImageUtilityService
 */
@injectable()
export class ImageUtilityServiceImpl implements ImageUtilityService {
  constructor(
    @inject(CoreTypes.RemoteMediaFetcher) private readonly remoteMediaFetcher: RemoteMediaFetcher,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) { }

  async getImageBase64FromUrls(urls: string[]): Promise<string[]> {
    const promises = urls.map(url => this.getImageBase64FromUrl(url));
    return await Promise.all(promises);
  }

  async getImageBase64FromUrl(url: string): Promise<string> {
    const maximumBytes = this.configService.getNumber("objectStorage.maxInputMediaBytes");
    const buffer = this.decodeDataUrl(url, maximumBytes) ?? (await this.remoteMediaFetcher.fetch(url, {
      defaultMimeType: "image/png",
      maximumBytes,
      timeoutMs: this.configService.getNumber("objectStorage.mediaFetchTimeoutMs"),
    })).buffer;
    const image = await Jimp.read(buffer);

    const base64Image = await image.getBase64(JimpMime.jpeg, { quality: 80 });
    return base64Image.replace(/^data:image\/(png|jpeg|jpg);base64,/, '')
  }

  private decodeDataUrl(value: string, maximumBytes: number): Buffer | null {
    const match = value.match(/^data:[^;,]+;base64,([A-Za-z0-9+/]*={0,2})$/);
    if (!match) return null;
    const buffer = Buffer.from(match[1], "base64");
    if (buffer.length > maximumBytes) throw new Error("Image input exceeds the configured size limit");
    return buffer;
  }
}
