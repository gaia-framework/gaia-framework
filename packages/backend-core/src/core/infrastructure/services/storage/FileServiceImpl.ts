import { inject, injectable } from "inversify";
import CoreTypes from "../../di/types.js";
import { FileService } from "../../../domain/ports/services/storage/FileService.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { RemoteMediaFetcher } from "../../../domain/ports/services/media/RemoteMediaFetcher.js";
import type { ConfigService } from "@gaia-framework/config";

@injectable()
export class FileServiceImpl implements FileService {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly remoteMediaFetcher: RemoteMediaFetcher,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) { }

  public async downloadImageAsBase64(url: string): Promise<string> {
    try {
      const maximumBytes = this.configService.getNumber("objectStorage.maxInputMediaBytes");
      const dataUrl = this.decodeDataUrl(url, maximumBytes);
      if (dataUrl) return dataUrl.toString("base64");

      const result = await this.remoteMediaFetcher.fetch(url, {
        defaultMimeType: "image/png",
        maximumBytes,
        timeoutMs: this.configService.getNumber("objectStorage.mediaFetchTimeoutMs"),
      });
      return result.buffer.toString("base64");
    } catch (error) {
      this.loggerService.error("Error downloading an image input reference", {
        category: "media_fetch_failed",
      });
      throw new Error('Failed to download image', { cause: error });
    }
  }

  private decodeDataUrl(value: string, maximumBytes: number): Buffer | null {
    const match = value.match(/^data:[^;,]+;base64,([A-Za-z0-9+/]*={0,2})$/);
    if (!match) return null;
    const buffer = Buffer.from(match[1], "base64");
    if (buffer.length > maximumBytes) throw new Error("Image input exceeds the configured size limit");
    return buffer;
  }
}
