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

  /** Hash and send one bounded slice at a time. Re-selecting the same file resumes on any client. */
  async uploadRecording(
    file: Blob, fileName: string, mimeType: string, partBytes: number,
    options?: RequestOptions & { onProgress?: (sent: number, total: number) => void },
  ): Promise<MediaDto> {
    if (!file.size || !Number.isSafeInteger(partBytes) || partBytes < 1 || partBytes > 8 * 1024 ** 2) {
      throw new Error("Invalid recording size or upload part size.");
    }
    const slice = (index: number) => file.slice(index * partBytes, (index + 1) * partBytes);
    const partHashes: string[] = [];
    for (let index = 0; index * partBytes < file.size; index++) {
      options?.signal?.throwIfAborted();
      const hash = await crypto.subtle.digest("SHA-256", await slice(index).arrayBuffer());
      partHashes.push(Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join(""));
    }

    options?.signal?.throwIfAborted();
    const json = { "Content-Type": "application/json" };
    const { uploadId, missingParts } = await this.requestJson<{ uploadId: string; missingParts: number[] }>(
      "/media/uploads", {
        method: "POST", headers: json, body: JSON.stringify({ fileName, mimeType, size: file.size, partHashes }),
      }, options, "Unable to start the upload",
    );
    if (typeof uploadId !== "string" || !/^[a-f0-9]{64}$/.test(uploadId) || !Array.isArray(missingParts) ||
        new Set(missingParts).size !== missingParts.length ||
        missingParts.some(index => !Number.isSafeInteger(index) || index < 0 || index >= partHashes.length)) {
      throw new Error("Invalid upload session.");
    }

    const base = "/media/uploads/" + uploadId;
    let sent = file.size - missingParts.reduce((total, index) => total + slice(index).size, 0);
    options?.onProgress?.(sent, file.size);
    for (const index of missingParts) {
      options?.signal?.throwIfAborted();
      const body = slice(index);
      const response = await this.transport.request(base + "/parts/" + index, {
        method: "PUT", body, signal: options?.signal,
        headers: { ...options?.headers, "Content-Type": "application/octet-stream" },
      }, options?.token);
      if (!response.ok) throw await createApiClientError(response, "Unable to upload recording part.");
      sent += body.size;
      options?.onProgress?.(sent, file.size);
    }
    options?.signal?.throwIfAborted();
    const result = await this.requestJson<MediaDto>(
      base + "/complete", { method: "POST", headers: json, body: "{}" }, options, "Unable to finish upload",
    );
    if (!result?.id || typeof result.id !== "string" || result.type !== (mimeType === "video/mp4" ? "video" : "audio")) {
      throw new Error("Invalid media upload receipt.");
    }
    return result;
  }

  async uploadVideo(video: Blob, fileName: string, options?: RequestOptions): Promise<MediaDto> {
    const body = new FormData();
    body.append("video", video, fileName);
    return this.requestJson("/media/videos", { method: "POST", body }, options, "Failed to upload video");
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
