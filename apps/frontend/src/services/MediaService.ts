import type {
  GaiaFrameworkClient,
  GenerateMusicParams,
  GenerateVideoParams,
  GenerateImageParams,
  MediaDto,
  MediaListParams,
  MediaListResponse,
} from "@gaia-framework/browser-sdk";

export class MediaService {
  constructor(private readonly client: GaiaFrameworkClient) {}

  listImageModels() {
    return this.client.models.getModels('image');
  }

  generateImage(params: GenerateImageParams, signal: AbortSignal) {
    return this.client.images.generateImage(params, { signal });
  }

  createLayerDocument(sourceMediaId: string, signal: AbortSignal) {
    return this.client.images.createLayerDocument(sourceMediaId, { signal });
  }

  listMusicModels() {
    return this.client.models.getModels('music');
  }

  generateMusic(params: GenerateMusicParams, signal: AbortSignal) {
    return this.client.music.generateMusic(params, { signal, delivery: 'library' });
  }

  listVideoModels() {
    return this.client.models.getModels('video');
  }

  generateVideo(params: GenerateVideoParams, signal: AbortSignal) {
    return this.client.videos.generateVideo(params, { signal, delivery: 'library' });
  }

  listMedia(params?: MediaListParams): Promise<MediaListResponse> {
    return this.client.media.listMedia(params);
  }

  getMedia(id: string, signal?: AbortSignal): Promise<MediaDto> {
    return this.client.media.getMedia(id, signal ? { signal } : undefined);
  }

  uploadRecording(file: File, mime: string, partBytes: number, signal: AbortSignal, onProgress: (sent: number, total: number) => void) {
    return this.client.media.uploadRecording(file, file.name, mime, partBytes, { signal, onProgress });
  }

  uploadVideo(video: File, signal: AbortSignal): Promise<MediaDto> {
    return this.client.media.uploadVideo(video, video.name, { signal });
  }

  uploadImage(image: File, signal: AbortSignal, fileName = image.name): Promise<MediaDto> {
    return this.client.media.uploadImage(image, fileName, { signal });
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
