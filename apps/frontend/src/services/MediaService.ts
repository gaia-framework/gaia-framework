import type {
  GaiaFrameworkClient,
  GenerateVideoParams,
  MediaDto,
  MediaListParams,
  MediaListResponse,
} from "@gaia-framework/browser-sdk";

export class MediaService {
  constructor(private readonly client: GaiaFrameworkClient) {}

  listVideoModels() {
    return this.client.models.getModels('video');
  }

  generateVideo(params: GenerateVideoParams, signal: AbortSignal) {
    return this.client.videos.generateVideo(params, { signal });
  }

  listMedia(params?: MediaListParams): Promise<MediaListResponse> {
    return this.client.media.listMedia(params);
  }

  getMedia(id: string, signal?: AbortSignal): Promise<MediaDto> {
    return this.client.media.getMedia(id, signal ? { signal } : undefined);
  }

  downloadImage(id: string, signal: AbortSignal): Promise<Response> {
    return this.client.media.downloadImage(id, { signal });
  }

  removeFromLibrary(id: string): Promise<MediaDto> {
    return this.client.media.removeFromLibrary(id);
  }

  deleteMedia(id: string): Promise<void> {
    return this.client.media.deleteMedia(id);
  }
}
