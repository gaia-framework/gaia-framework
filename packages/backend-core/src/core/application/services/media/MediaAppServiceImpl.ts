import { inspectChatAudio } from './ChatAudio.js';
import {
  DEFAULT_AUDIO_DURATION,
  DEFAULT_AUDIO_UPLOAD_BYTES,
  videoUploadLimit,
} from '../../../domain/models/media/VideoUpload.js';
import { createReadStream } from 'node:fs';
import { fileTypeFromFile } from 'file-type';
import type { ConfigService } from '@gaia-framework/config';
import { execFile } from 'node:child_process';
import { mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { createHash } from "node:crypto";
import { inject, injectable, optional } from "inversify";
import type { Media } from "../../../domain/models/media/Media.js";
import type { MediaContentItem } from "../../../domain/models/messages/Message.js";
import {
  MediaInUseError,
  type MediaDeletionOptions,
  type MediaRepository,
} from "../../../domain/ports/repositories/media/MediaRepository.js";
import type { ObjectStorageService } from "../../../domain/ports/services/storage/ObjectStorageService.js";
import type { MediaFormatPolicy } from "../../../domain/ports/services/media/MediaFormatPolicy.js";
import type { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import type { MediaDto, MediaListResponseDto } from "../../dtos/media/responses/MediaDto.js";
import { MediaMapper } from "../../mappers/media/MediaMapper.js";
import type { MediaDeliveryService } from "./MediaDeliveryService.js";
import { MAX_LIBRARY_IMAGE_BYTES } from "./MediaAppService.js";
import { ContentMediaStorageError } from "../../../domain/errors/ContentMediaStorageError.js";
import type {
  CleanupOrphanMediaResult,
  ConnectedDeviceMediaUploadResult,
  IngestConnectedDeviceMediaInput,
  IngestConnectedDeviceMediaFileInput,
  MediaAppService,
  MediaListInput,
  VideoReferenceClipInfo,
  RetryPendingMediaDeletionResult,
} from "./MediaAppService.js";
import type { MediaUploadService } from "./MediaUploadService.js";
import type { ImageEditOperationRepository } from "../../../domain/ports/repositories/media/ImageEditOperationRepository.js";

@injectable()
export class MediaAppServiceImpl implements MediaAppService {
  private activeImageDownloads = 0;
  private activeAudioDownloads = 0;
  private activeClipInspections = 0;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.MediaRepository) private readonly mediaRepository: MediaRepository,
    @inject(CoreTypes.ObjectStorageService) private readonly objectStorage: ObjectStorageService,
    @inject(CoreTypes.MediaDeliveryService) private readonly mediaDeliveryService: MediaDeliveryService,
    @inject(CoreTypes.MediaFormatPolicy) private readonly mediaFormatPolicy: MediaFormatPolicy,
    @inject(CoreTypes.MediaUploadService) private readonly mediaUploadService: MediaUploadService,
    @inject(CoreTypes.MetricsService) @optional() private readonly metricsService?: MetricsService,
    @inject(CoreTypes.ImageEditOperationRepository) @optional() private readonly imageEditOperations?: ImageEditOperationRepository,
    @inject(CoreTypes.ConfigService) @optional() private readonly config?: ConfigService,
  ) {}

  async listMedia(userId: string, input: MediaListInput = {}): Promise<MediaListResponseDto> {
    const page = await this.mediaRepository.list({
      userId,
      listedOnly: true,
      type: input.type,
      origin: input.origin,
      query: input.query,
      sort: input.sort ?? "newest",
      limit: input.limit ?? 50,
      cursor: this.decodeCursor(input.cursor),
    });
    const items = await Promise.all(page.items.map(media => this.toDto(media)));
    const last = page.items.at(-1);

    return {
      items,
      nextCursor: page.hasMore && last ? this.encodeCursor(last) : null,
    };
  }

  async getMedia(id: string, userId: string): Promise<MediaDto> {
    return this.toDto(await this.requireOwnedMedia(id, userId));
  }

  async uploadAudio(
    userId: string, input: { path: string; size: number; fileName: string; mimeType: string }, signal: AbortSignal,
  ): Promise<MediaDto> {
    const maximum = this.config?.getOptionalNumber('objectStorage.maxAudioUploadBytes') ?? DEFAULT_AUDIO_UPLOAD_BYTES;
    if (input.size > maximum) throw new AppError(413, 'Recording exceeds the configured upload limit.');
    const seconds = this.config?.getOptionalNumber('objectStorage.maxAudioDurationSeconds') ?? DEFAULT_AUDIO_DURATION;
    const { extension, duration } = await inspectChatAudio(input.path, input.mimeType, seconds, signal);
    return this.saveRecording(userId, input, 'audio', input.mimeType, extension, duration, signal);
  }

  async uploadVideo(
    userId: string,
    input: { path: string; size: number; fileName: string },
    signal: AbortSignal,
  ): Promise<MediaDto> {
    const limit = videoUploadLimit(this.config?.getOptionalNumber('objectStorage.maxVideoUploadBytes'));
    if (input.size > limit) throw new AppError(413, 'Video exceeds the configured upload limit.', { code: 'media_video_too_large' });
    if (this.activeClipInspections >= 2) throw new AppError(429, 'Too many clip inspections. Try again shortly.');

    this.activeClipInspections++;
    try {
      const { duration, width, height } = await this.probeUpload(input.path, signal);
      return await this.saveRecording(userId, input, 'video', 'video/mp4', 'mp4', duration, signal, { width, height });
    } finally {
      this.activeClipInspections--;
    }
  }

  private async saveRecording(
    userId: string, input: { path: string; size: number; fileName: string },
    type: 'audio' | 'video', mimeType: string, extension: string, duration: number, signal: AbortSignal,
    resolution?: { width: number; height: number },
  ): Promise<MediaDto> {
    try {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(input.path, { signal })) hash.update(chunk);
      const contentHash = hash.digest('hex');
      const stem = (input.fileName.split(/[\\/]/).pop() ?? '')
        .replace(/\p{Cc}/gu, '').replace(/\.[^.]+$/, '').trim().slice(0, 160).trimEnd();
      const displayFileName = `${stem || (type === 'audio' ? 'Audio' : 'Video')}.${extension}`;
      const nameHash = createHash('sha256').update(displayFileName).digest('hex');
      const media = await this.mediaUploadService.store({
        userId, type, mimeType, extension,
        stagedFile: { path: input.path, size: input.size },
        fileName: contentHash, displayFileName, contentHash,
        path: `users/${userId}/library/${type}s/${nameHash}`,
        origin: 'uploaded', referenceState: 'independent', listedAt: new Date(),
        duration, resolution, abortSignal: signal,
      });
      return media.listedAt ? this.toDto(media) : this.setLibraryStatus(media.id, userId, true);
    } catch (cause) {
      if (cause instanceof ContentMediaStorageError) {
        throw new AppError(503, 'Media storage is temporarily unavailable.', { code: 'media_upload_unavailable', cause });
      }
      throw cause;
    }
  }

  private async probeUpload(path: string, signal: AbortSignal) {
    try {
      if ((await fileTypeFromFile(path))?.mime !== 'video/mp4') throw new Error('Invalid MP4 signature');
      const { stdout } = await promisify(execFile)(process.env.FFPROBE_PATH || 'ffprobe', [
        '-v', 'error', '-max_alloc', '134217728', '-protocol_whitelist', 'file', '-f', 'mov',
        '-enable_drefs', '0', '-use_absolute_path', '0', '-select_streams', 'V:0',
        '-show_entries', 'stream=width,height,duration:format=duration', '-of', 'json', path,
      ], { signal, timeout: 30_000, windowsHide: true, maxBuffer: 65536 });
      const info = JSON.parse(stdout);
      const stream = info.streams?.[0];
      const width = Number(stream?.width);
      const height = Number(stream?.height);
      const duration = Number(stream?.duration || info.format?.duration);
      if (!(width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 8192 * 4320
        && duration > 0 && duration <= 86400)) throw new Error('Invalid MP4 stream');
      return { duration, width, height };
    } catch (cause) {
      signal.throwIfAborted();
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') throw new AppError(503, 'MP4 inspection is unavailable.');
      throw new AppError(415, 'Choose a readable MP4 with a video track.', { code: 'unsupported_media_video' });
    }
  }

  async uploadImage(
    userId: string,
    { bytes, mimeType, fileName }: { bytes: Buffer; mimeType: string; fileName: string },
    signal?: AbortSignal,
  ): Promise<MediaDto> {
    if (bytes.length > MAX_LIBRARY_IMAGE_BYTES) {
      throw new AppError(413, 'Images must be 20 MB or smaller.', { code: 'media_image_too_large' });
    }

    const format = await this.mediaFormatPolicy.validate('image', mimeType, bytes).catch(() => undefined);
    if (!format || !['image/png', 'image/jpeg', 'image/webp'].includes(format.mimeType)) {
      throw new AppError(415, 'Choose a valid PNG, JPEG, or WebP image.', { code: 'unsupported_media_image' });
    }

    const stem = (fileName.split(/[\\/]/).pop() ?? '')
      .replace(/\p{Cc}/gu, '').replace(/\.[^.]+$/, '').trim().slice(0, 160).trimEnd();
    const contentHash = createHash('sha256').update(bytes).digest('hex');
    const displayFileName = `${stem || 'Image'}.${format.extension}`;
    const nameHash = createHash('sha256').update(displayFileName).digest('hex');

    try {
      const media = await this.mediaUploadService.store({
        userId,
        type: 'image',
        buffer: bytes,
        mimeType: format.mimeType,
        extension: format.extension,
        contentHash,
        fileName: contentHash,
        displayFileName,
        path: `users/${userId}/library/images/${nameHash}`,
        origin: 'uploaded',
        referenceState: 'independent',
        listedAt: new Date(),
        abortSignal: signal,
      });
      return media.listedAt ? this.toDto(media) : this.setLibraryStatus(media.id, userId, true);
    } catch (cause) {
      if (cause instanceof ContentMediaStorageError) {
        throw new AppError(503, 'Image storage is temporarily unavailable.', { code: 'media_upload_unavailable', cause });
      }
      throw cause;
    }
  }

  async inspectVideoReferenceClip(
    id: string, userId: string, maximumBytes: number, signal?: AbortSignal,
    includeBytes = false, audioMimeTypes?: readonly string[],
  ): Promise<VideoReferenceClipInfo> {
    const media = await this.requireOwnedMedia(id, userId);
    const inspectRecording = media.type === 'audio' && audioMimeTypes?.includes(media.mimeType);
    const formats: Record<string, string> = {
      'video/mp4': 'mov', 'video/quicktime': 'mov', 'audio/wav': 'wav', 'audio/mpeg': 'mp3',
    };
    const format = formats[media.mimeType];
    if ((!format && !inspectRecording) || media.fileSize > maximumBytes) throw new AppError(415, 'Unsupported reference clip.');
    const deadline = AbortSignal.timeout(30_000);
    const abortSignal = signal ? AbortSignal.any([deadline, signal]) : deadline;
    if (this.activeClipInspections >= 2) throw new AppError(429, 'Too many clip inspections. Try again shortly.');
    this.activeClipInspections++;
    let directory: string | undefined;
    try {
      directory = await mkdtemp(join(tmpdir(), 'gaia-video-reference-'));
      const bytes = await this.objectStorage.getObject({key: media.key, bucket: media.bucket}, {maxBytes: maximumBytes, abortSignal});
      if (bytes.length !== media.fileSize || !bytes.length) throw new Error('Incomplete clip');
      const path = join(directory, 'source');
      await writeFile(path, bytes, { mode: 0o600, signal: abortSignal });
      if (inspectRecording) {
        const seconds = this.config?.getOptionalNumber('objectStorage.maxAudioDurationSeconds') ?? DEFAULT_AUDIO_DURATION;
        const { duration } = await inspectChatAudio(path, media.mimeType, seconds, abortSignal, 'video-reference');
        return includeBytes ? { duration, bytes } : { duration };
      }
      const { stdout } = await promisify(execFile)(process.env.FFPROBE_PATH || 'ffprobe', [
        '-v', 'error', '-protocol_whitelist', 'file', '-f', format,
        ...(format === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []),
        '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate:format=duration', '-of', 'json', path,
      ], { signal: abortSignal, windowsHide: true, maxBuffer: 64 * 1024 });
      const result = JSON.parse(stdout);
      const duration = Number(result.format?.duration);
      const streams: {codec_type: string; codec_name: string; width: number; height: number; avg_frame_rate: string}[] = result.streams ?? [];
      const stream = streams.find(item => item.codec_type === media.type);
      if (!stream || !Number.isFinite(duration) || duration <= 0) throw new Error('Invalid clip');
      const clip = includeBytes ? { duration, bytes } : { duration };
      if (media.type !== 'video') return clip;
      const [numerator, denominator] = stream.avg_frame_rate.split('/').map(Number);
      return { ...clip, video: {codec: stream.codec_name, width: stream.width, height: stream.height,
        frameRate: numerator / denominator, audioCodec: streams.find(item => item.codec_type === 'audio')?.codec_name}};
    } catch (error) {
      signal?.throwIfAborted();
      if (deadline.aborted) throw new AppError(504, 'The saved clip took too long to inspect.');
      if (error instanceof AppError) throw error;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new AppError(503, 'Install ffprobe to use video or audio references.');
      throw new AppError(415, 'The saved clip could not be inspected.');
    } finally {
      this.activeClipInspections--;
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  }

  /** Bounded original WAV delivery through GAIA, independent of object-store browser CORS. */
  async downloadAudio(
    id: string,
    userId: string,
    signal?: AbortSignal
  ): Promise<{ bytes: Buffer; mimeType: string; fileName: string }> {
    const maxBytes = 14_400_044;
    const media = await this.requireOwnedMedia(id, userId);

    if (media.type !== 'audio' || media.mimeType !== 'audio/wav' || media.fileSize > maxBytes) {
      throw new AppError(415, 'This recording cannot be downloaded.', { code: 'unsupported_audio_download' });
    }

    if (this.activeAudioDownloads >= 4)
      throw new AppError(429, 'Too many recording downloads. Try again shortly.', { code: 'audio_download_limit' });

    this.activeAudioDownloads++;
    const abortSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000);

    try {
      abortSignal.throwIfAborted();
      const bytes = await this.objectStorage.getObject({ key: media.key, bucket: media.bucket }, { maxBytes, abortSignal });
      abortSignal.throwIfAborted();

      if (bytes.length < 44 || bytes.length > maxBytes || bytes.length !== media.fileSize
        || bytes.toString('ascii', 0, 4) !== 'RIFF'
        || bytes.toString('ascii', 8, 12) !== 'WAVE' || bytes.readUInt32LE(4) + 8 !== bytes.length)
        throw new Error('Invalid stored WAV');

      await this.requireOwnedMedia(id, userId);

      return { bytes, mimeType: 'audio/wav', fileName: 'gaia-message.wav' };
    } catch {
      throw new AppError(503, 'The original recording is temporarily unavailable.', { code: 'audio_download_unavailable' });
    } finally {
      this.activeAudioDownloads--;
    }
  }

  /** Read original private image bytes through storage ports, never through a caller-supplied URL. */
  async downloadImage(
    id: string,
    userId: string,
    signal?: AbortSignal
  ): Promise<{ bytes: Buffer; mimeType: string; fileName: string }> {
    const maxBytes = 40 * 1024 * 1024;
    const media = await this.requireOwnedMedia(id, userId);

    if (media.type !== 'image' || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(media.mimeType)
      || media.fileSize > maxBytes) {
      throw new AppError(415, 'This image cannot be downloaded.', { code: 'unsupported_image_download' });
    }
    if (this.activeImageDownloads >= 4) {
      throw new AppError(429, 'Too many image downloads. Try again shortly.', { code: 'image_download_limit' });
    }

    this.activeImageDownloads++;
    const deadline = AbortSignal.timeout(30_000);
    const abortSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;

    try {
      abortSignal.throwIfAborted();
      const bytes = await this.objectStorage.getObject({ key: media.key, bucket: media.bucket }, { maxBytes, abortSignal });
      abortSignal.throwIfAborted();

      if (!bytes.length || bytes.length > maxBytes || (media.fileSize > 0 && bytes.length !== media.fileSize)) {
        throw new Error('Invalid stored image size');
      }

      const format = await this.mediaFormatPolicy.validate('image', media.mimeType, bytes);
      abortSignal.throwIfAborted();

      if (format.mimeType !== media.mimeType)
        throw new Error('Invalid stored image type');

      const stem = (media.fileName?.split(/[\\/]/).pop() || 'gaia-image')
        .replace(/[^a-zA-Z0-9._ -]/g, '_').replace(/\.[^.]+$/, '').slice(0, 160) || 'gaia-image';
      const extension = media.mimeType === 'image/jpeg' ? 'jpg' : media.mimeType.split('/')[1];

      return { bytes, mimeType: media.mimeType, fileName: `${stem}.${extension}` };
    } catch {
      throw new AppError(503, 'The original image is temporarily unavailable.', { code: 'image_download_unavailable' });
    } finally {
      this.activeImageDownloads--;
    }
  }

  async getMediaContent(id: string, userId: string): Promise<MediaContentItem> {
    const media = await this.requireOwnedMedia(id, userId);

    return { type: media.type, mediaId: media.id } as MediaContentItem;
  }

  async setLibraryStatus(id: string, userId: string, listed: boolean): Promise<MediaDto> {
    const media = await this.mediaRepository.setListed(id, userId, listed);

    if (!media)
      throw this.notFound();

    return this.toDto(media);
  }

  async deleteMedia(id: string, userId: string, options?: MediaDeletionOptions): Promise<void> {
    try {
      const media = await this.mediaRepository.claimDeletion(id, userId, options);

      if (!media && options?.unlistedOnly) return;
      if (!media)
        throw this.notFound();

      try {
        await this.objectStorage.deleteObject({ key: media.key, bucket: media.bucket });
      } catch (cause) {
        this.loggerService.warn("[MediaAppService] Media object deletion will be retried", {
          mediaId: media.id,
          category: "object_storage_unavailable",
        });

        throw new AppError(503, "Media storage is temporarily unavailable.", {
          code: "content_storage_unavailable",
          cause: cause instanceof Error ? cause : undefined,
        });
      }

      await this.mediaRepository.completeDeletion(media.id);
    } catch (error) {
      if (error instanceof MediaInUseError) {
        throw new AppError(409, "Media is still used by durable content.", {
          code: "media_in_use",
        });
      }

      throw error;
    }
  }

  async ingestConnectedDeviceMedia(
    input: IngestConnectedDeviceMediaInput,
  ): Promise<ConnectedDeviceMediaUploadResult> {
    return this.storeConnectedDeviceMedia(input, false);
  }

  async stageConnectedDeviceMedia(
    input: IngestConnectedDeviceMediaInput,
  ): Promise<ConnectedDeviceMediaUploadResult> {
    return this.storeConnectedDeviceMedia(input, true);
  }

  async stageConnectedDeviceMediaFile(
    input: IngestConnectedDeviceMediaFileInput,
  ): Promise<ConnectedDeviceMediaUploadResult> {
    const file = await stat(input.filePath);

    if (!file.isFile() || file.size <= 0 || file.size !== input.fileSize || !/^[a-f0-9]{64}$/.test(input.contentHash)) {
      throw new AppError(422, "Connected-device media is invalid.", { code: "invalid_media" });
    }

    const handle = await open(input.filePath, "r");
    let prefix: Buffer;

    try {
      prefix = Buffer.alloc(Math.min(file.size, 64 * 1024));
      const result = await handle.read(prefix, 0, prefix.length, 0);
      prefix = prefix.subarray(0, result.bytesRead);
    } finally {
      await handle.close();
    }

    const mediaType = this.typeForMimeType(input.mimeType);
    let format;

    try {
      format = await this.mediaFormatPolicy.validate(mediaType, input.mimeType, prefix);
    } catch (cause) {
      throw new AppError(422, "Connected-device media is invalid.", {
        code: "invalid_media",
        cause: cause instanceof Error ? cause : undefined,
      });
    }

    const transferId = typeof input.metadata?.artifactTransferId === "string"
      ? input.metadata.artifactTransferId.slice(0, 128)
      : undefined;
    const saved = await this.mediaUploadService.store({
      userId: input.userId,
      type: mediaType,
      mimeType: format.mimeType,
      stagedFile: { path: input.filePath, size: input.fileSize },
      contentHash: input.contentHash,
      extension: format.extension,
      path: `users/${input.userId}/connected-devices/${input.deviceId}/captures`,
      fileName: transferId ? `${transferId}-${input.contentHash}` : input.contentHash,
      contentDisposition: "inline",
      origin: input.origin ?? "connected_device",
      metadata: this.connectedDeviceMetadata(input),
      duration: input.duration ?? null,
      resolution: input.resolution ?? null,
      prompt: null,
      generationModel: null,
      listedAt: null,
      referenceState: "pending_reference",
      abortSignal: input.abortSignal,
    });

    return {
      mediaId: saved.id,
      media: await this.toDto(saved),
      mimeType: saved.mimeType,
      fileSize: saved.fileSize
    };
  }

  async publishStagedConnectedDeviceMedia(
    id: string,
    userId: string,
    options: { listed?: boolean } = {},
  ): Promise<ConnectedDeviceMediaUploadResult> {
    const saved = await this.mediaRepository.activateStagedConnectedDeviceMedia(id, userId, options.listed ?? true);

    if (!saved)
      throw this.notFound();

    return {
      mediaId: saved.id,
      media: await this.toDto(saved),
      mimeType: saved.mimeType,
      fileSize: saved.fileSize
    };
  }

  async discardStagedConnectedDeviceMedia(id: string, userId: string): Promise<void> {
    const existing = await this.mediaRepository.findByIdForUser(id, userId);

    if (!existing || !["connected_device", "tool_output"].includes(existing.origin)
      || existing.referenceState !== "pending_reference" || existing.listedAt)
      return;

    await this.deleteMedia(id, userId);
  }

  private async storeConnectedDeviceMedia(
    input: IngestConnectedDeviceMediaInput,
    staged: boolean,
  ): Promise<ConnectedDeviceMediaUploadResult> {
    if (!input.buffer.length || input.fileSize <= 0 || input.fileSize !== input.buffer.length) {
      throw new AppError(422, "Connected-device media is invalid.", {
        code: "invalid_media",
      });
    }

    let format;
    const mediaType = this.typeForMimeType(input.mimeType);

    try {
      format = await this.mediaFormatPolicy.validate(mediaType, input.mimeType, input.buffer);
    } catch (cause) {
      throw new AppError(422, "Connected-device media is invalid.", {
        code: "invalid_media",
        cause: cause instanceof Error ? cause : undefined,
      });
    }

    const contentHash = createHash("sha256").update(input.buffer).digest("hex");
    const now = new Date();
    const transferId = typeof input.metadata?.artifactTransferId === "string"
      ? input.metadata.artifactTransferId.slice(0, 128)
      : undefined;
    const saved = await this.mediaUploadService.store({
      userId: input.userId,
      type: mediaType,
      mimeType: format.mimeType,
      buffer: input.buffer,
      contentHash,
      extension: format.extension,
      path: `users/${input.userId}/connected-devices/${input.deviceId}/captures`,
      fileName: staged && transferId ? `${transferId}-${contentHash}` : contentHash,
      contentDisposition: mediaType === "document"
        ? `attachment; filename="gaia-document.${format.extension}"`
        : "inline",
      origin: "connected_device",
      metadata: this.connectedDeviceMetadata(input),
      duration: null,
      resolution: null,
      prompt: null,
      generationModel: null,
      listedAt: staged ? null : now,
      referenceState: staged ? "pending_reference" : "independent",
    });

    return {
      mediaId: saved.id,
      media: await this.toDto(saved),
      mimeType: saved.mimeType,
      fileSize: saved.fileSize,
    };
  }

  async retryPendingDeletions(options: {
    limit: number;
    abortSignal?: AbortSignal;
  }): Promise<RetryPendingMediaDeletionResult> {
    const pending = await this.mediaRepository.findDeletionPending(Math.max(1, options.limit));
    let deleted = 0;
    let deferred = 0;

    for (const media of pending) {
      options.abortSignal?.throwIfAborted();

      try {
        await this.objectStorage.deleteObject({ key: media.key, bucket: media.bucket });
        await this.mediaRepository.completeDeletion(media.id);

        deleted += 1;
      } catch {
        deferred += 1;
        this.loggerService.warn("[MediaAppService] Pending media deletion remains deferred", {
          mediaId: media.id,
          category: "object_storage_unavailable",
        });
      }
    }

    return { attempted: pending.length, deleted, deferred };
  }

  async cleanupOrphanMedia(options: {
    olderThan: Date;
    batchSize: number;
    maxBatches: number;
    abortSignal?: AbortSignal;
  }): Promise<CleanupOrphanMediaResult> {
    options.abortSignal?.throwIfAborted();

    await this.imageEditOperations?.recoverExpired();

    let claimed = 0;
    let deleted = 0;
    let deferred = 0;

    for (let batch = 0; batch < Math.max(1, options.maxBatches); batch += 1) {
      options.abortSignal?.throwIfAborted();
      const claims = await this.mediaRepository.claimOrphanDeletions(
        options.olderThan,
        Math.max(1, options.batchSize),
      );

      if (claims.length === 0)
        break;

      claimed += claims.length;

      for (const claim of claims) {
        this.metricsService?.incrementCounter("media_orphan_claim_total", 1, {
          reason: claim.reason,
        });
        const item = claim.media;
        options.abortSignal?.throwIfAborted();

        try {
          await this.objectStorage.deleteObject({ key: item.key, bucket: item.bucket });
          await this.mediaRepository.completeDeletion(item.id);

          deleted += 1;
        } catch {
          deferred += 1;
          this.metricsService?.incrementCounter("media_orphan_deletion_deferred_total");
          this.loggerService.warn("[MediaAppService] Orphan media deletion remains deferred", {
            mediaId: item.id,
            category: "object_storage_unavailable",
          });
        }
      }

      if (claims.length < Math.max(1, options.batchSize))
        break;
    }

    this.metricsService?.incrementCounter("media_orphan_cleanup_completed_total", 1, {
      outcome: deferred > 0 ? "deferred" : "complete",
    });

    return { claimed, deleted, deferred };
  }

  private async requireOwnedMedia(id: string, userId: string): Promise<Media> {
    const media = await this.mediaRepository.findByIdForUser(id, userId);

    if (media?.status !== "ready")
      throw this.notFound();

    return media;
  }

  private async toDto(media: Media): Promise<MediaDto> {
    return MediaMapper.toDto(media, await this.mediaDeliveryService.createDeliveryUrl(media));
  }

  private notFound(): AppError {
    return new AppError(404, "Media was not found.", { code: "media_not_found" });
  }

  private encodeCursor(media: Media): string {
    return Buffer.from(JSON.stringify({ createdAt: media.createdAt.toISOString(), id: media.id }))
      .toString("base64url");
  }

  private decodeCursor(value?: string | null): { createdAt: Date; id: string } | null {
    if (!value)
      return null;

    try {
      const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as {
        createdAt?: string;
        id?: string;
      };
      const createdAt = new Date(String(parsed.createdAt));

      if (!parsed.id || Number.isNaN(createdAt.getTime()))
        throw new Error("invalid cursor");

      return { createdAt, id: parsed.id };
    } catch {
      throw new AppError(400, "The media cursor is invalid.", { code: "invalid_cursor" });
    }
  }

  private typeForMimeType(mimeType: string): Media["type"] {
    if (mimeType.startsWith("image/"))
      return "image";
    if (mimeType.startsWith("audio/"))
      return "audio";
    if (mimeType.startsWith("video/"))
      return "video";

    return "document";
  }

  private connectedDeviceMetadata(input: IngestConnectedDeviceMediaInput | IngestConnectedDeviceMediaFileInput): Record<string, unknown> {
    const source = {
      ...input.metadata,
      deviceId: input.deviceId,
      sessionId: input.sessionId ?? undefined,
      connectionId: input.connectionId ?? undefined,
      source: input.source,
      eventType: input.eventType,
      reason: input.reason,
    };
    const sanitized: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(source)) {
      if (!/^[A-Za-z0-9_.-]{1,80}$/.test(key) || value === undefined)
        continue;
      if (typeof value === "string")
        sanitized[key] = value.slice(0, 500);
      else if (typeof value === "number" && Number.isFinite(value))
        sanitized[key] = value;
      else if (typeof value === "boolean" || value === null)
        sanitized[key] = value;
    }

    return sanitized;
  }
}
