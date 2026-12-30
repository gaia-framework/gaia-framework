import type { MediaListResponseDto, MediaDto } from "../../dtos/media/responses/MediaDto.js";
import type { MediaOrigin, MediaType } from "../../../domain/models/media/Media.js";
import type { MediaContentItem } from "../../../domain/models/messages/Message.js";
import type { MediaDeletionOptions } from "../../../domain/ports/repositories/media/MediaRepository.js";

export interface MediaListInput {
  cursor?: string | null;
  limit?: number;
  type?: MediaType;
  origin?: MediaOrigin;
  query?: string;
  sort?: "newest" | "oldest";
}

export interface IngestConnectedDeviceMediaInput {
  userId: string;
  deviceId: string;
  sessionId?: string | null;
  connectionId?: string | null;
  buffer: Buffer;
  mimeType: string;
  fileSize: number;
  source?: string;
  eventType?: string;
  reason?: string;
  metadata?: Record<string, unknown>;
}

export interface IngestConnectedDeviceMediaFileInput extends Omit<IngestConnectedDeviceMediaInput, "buffer"> {
  filePath: string;
  contentHash: string;
  origin?: Extract<MediaOrigin, "connected_device" | "tool_output">;
  duration?: number | null;
  resolution?: { width: number; height: number } | null;
  abortSignal?: AbortSignal;
}

export interface ConnectedDeviceMediaUploadResult {
  mediaId: string;
  media: MediaDto;
  mimeType: string;
  fileSize: number;
}

export interface RetryPendingMediaDeletionResult {
  attempted: number;
  deleted: number;
  deferred: number;
}

export interface CleanupOrphanMediaResult {
  claimed: number;
  deleted: number;
  deferred: number;
}

export interface VideoReferenceClipInfo {
  duration: number;
  bytes?: Buffer;
  video?: { codec: string; width: number; height: number; frameRate: number; audioCodec?: string };
}

export const MAX_LIBRARY_IMAGE_BYTES = 20 * 1024 * 1024;

export interface MediaAppService {
  listMedia(userId: string, input?: MediaListInput): Promise<MediaListResponseDto>;
  uploadAudio(userId: string, input: { path: string; size: number; fileName: string; mimeType: string }, signal: AbortSignal): Promise<MediaDto>;
  uploadVideo(userId: string, input: { path: string; size: number; fileName: string }, signal: AbortSignal): Promise<MediaDto>;
  uploadImage(userId: string, input: { bytes: Buffer; mimeType: string; fileName: string }, signal?: AbortSignal): Promise<MediaDto>;
  getMedia(id: string, userId: string): Promise<MediaDto>;
  inspectVideoReferenceClip(
    id: string, userId: string, maximumBytes: number, signal?: AbortSignal,
    includeBytes?: boolean, audioMimeTypes?: readonly string[],
  ): Promise<VideoReferenceClipInfo>;
  downloadImage(
    id: string,
    userId: string,
    signal?: AbortSignal
  ): Promise<{ bytes: Buffer; mimeType: string; fileName: string }>;
  downloadAudio(
    id: string,
    userId: string,
    signal?: AbortSignal
  ): Promise<{ bytes: Buffer; mimeType: string; fileName: string }>;
  getMediaContent(id: string, userId: string): Promise<MediaContentItem>;
  setLibraryStatus(id: string, userId: string, listed: boolean): Promise<MediaDto>;
  deleteMedia(id: string, userId: string, options?: MediaDeletionOptions): Promise<void>;
  ingestConnectedDeviceMedia(input: IngestConnectedDeviceMediaInput): Promise<ConnectedDeviceMediaUploadResult>;
  stageConnectedDeviceMedia(input: IngestConnectedDeviceMediaInput): Promise<ConnectedDeviceMediaUploadResult>;
  stageConnectedDeviceMediaFile(input: IngestConnectedDeviceMediaFileInput): Promise<ConnectedDeviceMediaUploadResult>;
  publishStagedConnectedDeviceMedia(
    id: string,
    userId: string,
    options?: { listed?: boolean },
  ): Promise<ConnectedDeviceMediaUploadResult>;
  discardStagedConnectedDeviceMedia(id: string, userId: string): Promise<void>;
  retryPendingDeletions(options: { limit: number; abortSignal?: AbortSignal }): Promise<RetryPendingMediaDeletionResult>;
  cleanupOrphanMedia(options: {
    olderThan: Date;
    batchSize: number;
    maxBatches: number;
    abortSignal?: AbortSignal;
  }): Promise<CleanupOrphanMediaResult>;
}
