import type {
  MediaDto,
  MediaListParams,
  MediaListResponse,
} from "../models/media/Media.js";
import { createApiClientError } from "./AuthClient.js";
import type { RequestOptions } from "../types/index.js";
import type { Transport } from "../transport/index.js";

export class MediaClient {
  constructor(private readonly transport: Transport) {}

  async listMedia(params: MediaListParams = {}, options?: RequestOptions): Promise<MediaListResponse> {
    const query = new URLSearchParams();
    if (params.cursor) query.set("cursor", params.cursor);
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    if (params.type) query.set("type", params.type);
    if (params.origin) query.set("origin", params.origin);
    if (params.query) query.set("query", params.query);
    if (params.sort) query.set("sort", params.sort);
    const suffix = query.size > 0 ? `?${query.toString()}` : "";
    return this.requestJson(`/media${suffix}`, { method: "GET" }, options, "Failed to list media");
  }

  async getMedia(id: string, options?: RequestOptions): Promise<MediaDto> {
    return this.requestJson(`/media/${encodeURIComponent(id)}`, { method: "GET" }, options, "Failed to get media");
  }

  async uploadImage(image: Blob, fileName: string, options?: RequestOptions): Promise<MediaDto> {
    const body = new FormData();
    body.append("image", image, fileName);
    return this.requestJson("/media/images", { method: "POST", body }, options, "Failed to upload image");
  }

  /** Authenticated original-image delivery; no credentials are forwarded to object storage. */
  async downloadImage(id: string, options?: RequestOptions): Promise<Response> {
    const response = await this.transport.request(`/media/${encodeURIComponent(id)}/download`, {
      method: 'GET', headers: { ...(options?.headers ?? {}) }, signal: options?.signal,
    }, options?.token);
    if (!response.ok) throw await createApiClientError(response, `Failed to download image: ${response.status}`);
    return response;
  }

  async addToLibrary(id: string, options?: RequestOptions): Promise<MediaDto> {
    return this.requestJson(`/media/${encodeURIComponent(id)}/library`, { method: "PUT" }, options, "Failed to add media to Library");
  }

  async removeFromLibrary(id: string, options?: RequestOptions): Promise<MediaDto> {
    return this.requestJson(`/media/${encodeURIComponent(id)}/library`, { method: "DELETE" }, options, "Failed to remove media from Library");
  }

  async deleteMedia(id: string, options?: RequestOptions): Promise<void> {
    const response = await this.transport.request(`/media/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { ...(options?.headers ?? {}) },
      signal: options?.signal,
    }, options?.token);
    if (!response.ok) throw await createApiClientError(response, `Failed to delete media: ${response.status}`);
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit,
    options: RequestOptions | undefined,
    fallback: string,
  ): Promise<T> {
    const response = await this.transport.request(path, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        ...(options?.headers ?? {}),
      },
      signal: options?.signal,
    }, options?.token);
    if (!response.ok) throw await createApiClientError(response, `${fallback}: ${response.status}`);
    return response.json() as Promise<T>;
  }
}
