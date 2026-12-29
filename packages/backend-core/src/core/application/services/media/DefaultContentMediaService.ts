import { generatedDownload } from '../../../../shared/utils/diagnostics/MediaStages.js';
import { DEFAULT_AUDIO_UPLOAD_BYTES, videoUploadLimit } from '../../../domain/models/media/VideoUpload.js';
import { createHash } from "node:crypto";
import { inject, injectable, optional } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import { ContentMediaStorageError } from "../../../domain/errors/ContentMediaStorageError.js";
import { InvalidMediaFormatError } from "../../../domain/errors/InvalidMediaFormatError.js";
import type { Media, MediaOrigin, MediaType } from "../../../domain/models/media/Media.js";
import { hasInlineProviderMedia, providerMediaType } from "../../../domain/services/media/DurableMediaGuard.js";
import { isEditMaskForSource } from "../../../domain/services/media/ImageEditPolicy.js";
import type {
  ContentItem,
  ImageEditSelectionPreview,
  LLMInputContentItem,
  MediaContentItem,
  MessageContentInput,
  ResolvedMediaContentItem,
  ToolInvocationDisplayValue,
} from "../../../domain/models/messages/Message.js";
import type { MediaRepository } from "../../../domain/ports/repositories/media/MediaRepository.js";
import type {
  BinaryMediaInput,
  ContentMediaContext,
  ContentMediaResolutionPurpose,
  ContentMediaService,
} from "../../../domain/ports/services/media/ContentMediaService.js";
import type { ObjectStorageService } from "../../../domain/ports/services/storage/ObjectStorageService.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import type { MediaDeliveryService } from "./MediaDeliveryService.js";
import type { RemoteMediaFetcher } from "../../../domain/ports/services/media/RemoteMediaFetcher.js";
import type { MediaFormatPolicy } from "../../../domain/ports/services/media/MediaFormatPolicy.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import type { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import type { MediaUploadService } from "./MediaUploadService.js";

type JsonObject = Record<string, unknown>;

const OMIT_STRUCTURED_VALUE = Symbol("omit-structured-media");

type StructuredTransformResult = JsonObject | typeof OMIT_STRUCTURED_VALUE | undefined;

interface ParsedDataUrl {
  mimeType: string;
  base64: string;
}

function base64Padding(value: string) {
  if (value.endsWith("==")) return 2;
  if (value.endsWith("=")) return 1;
  return 0;
}

@injectable()
export class DefaultContentMediaService implements ContentMediaService {
  constructor(
    @inject(CoreTypes.ObjectStorageService) private readonly objectStorage: ObjectStorageService,
    @inject(CoreTypes.MediaRepository) private readonly mediaRepository: MediaRepository,
    @inject(CoreTypes.MediaDeliveryService) private readonly mediaDeliveryService: MediaDeliveryService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly remoteMediaFetcher: RemoteMediaFetcher,
    @inject(CoreTypes.MediaFormatPolicy) private readonly mediaFormatPolicy: MediaFormatPolicy,
    @inject(CoreTypes.MediaUploadService) private readonly mediaUploadService: MediaUploadService,
    @inject(CoreTypes.MetricsService) @optional() private readonly metricsService?: MetricsService,
  ) {}

  async storeContentMedia(
    content: MessageContentInput[],
    context: ContentMediaContext,
  ): Promise<ContentItem[]> {
    const stored = await Promise.all(content.map((item, index) => this.storeContentItem(item, context, index)));
    this.assertDurableContent(stored);

    return stored;
  }

  async storeBinaryMedia(
    input: BinaryMediaInput,
    context: ContentMediaContext,
  ): Promise<MediaContentItem> {
    const media = await this.persistBinaryMedia(
      input.type,
      input.data,
      input.mimeType,
      context,
      0,
    );

    return {
      type: input.type,
      mediaId: media.id,
      ...(input.contentItemId ? { contentItemId: input.contentItemId } : {}),
    } as MediaContentItem;
  }

  async stageChatMedia(
    mediaId: string, userId: string, type: 'video' | 'audio', path: string, signal?: AbortSignal, maxBytes?: number,
  ) {
    const media = await this.requireOwnedMedia(mediaId, userId, type);
    const maximum = type === 'video'
      ? videoUploadLimit(this.configService.getOptionalNumber('objectStorage.maxVideoUploadBytes'))
      : this.configService.getOptionalNumber('objectStorage.maxAudioUploadBytes') ?? DEFAULT_AUDIO_UPLOAD_BYTES;
    if ((type === 'video' && media.mimeType !== 'video/mp4') || media.fileSize > Math.min(maximum, maxBytes ?? maximum)) {
      throw new AppError(413, 'This recording exceeds the processing limit.', { code: 'media_input_too_large' });
    }
    if (!this.objectStorage.stageObject) throw new ContentMediaStorageError('Streaming storage is unavailable');
    await this.objectStorage.stageObject({ key: media.key, bucket: media.bucket }, path, media.fileSize, signal);
    return { mimeType: media.mimeType, size: media.fileSize };
  }

  async readChatVideo(mediaId: string, userId: string, signal?: AbortSignal): Promise<Uint8Array> {
    const media = await this.requireOwnedMedia(mediaId, userId, 'video');
    const maxBytes = videoUploadLimit(this.configService.getOptionalNumber('objectStorage.maxVideoUploadBytes'));
    if (media.mimeType !== 'video/mp4' || media.fileSize > maxBytes) {
      throw new ContentMediaStorageError('Video is not available for chat.');
    }

    return this.objectStorage.getObject({ key: media.key, bucket: media.bucket }, { maxBytes, abortSignal: signal });
  }

  async resolveContentMedia(
    content: ContentItem[],
    purpose: ContentMediaResolutionPurpose,
    userId?: string,
    videoMode?: 'defer' | 'history',
  ): Promise<LLMInputContentItem[]> {
    const mediaIds = content.flatMap(item => {
      if (!this.isCanonicalMediaItem(item)) return [];
      return purpose === 'delivery' && userId && item.type === 'image' && item.editMaskMediaId
        ? [item.mediaId, item.editMaskMediaId] : [item.mediaId];
    });
    const mediaRows = userId === undefined
      ? await this.mediaRepository.findByIds(mediaIds)
      : await this.mediaRepository.findByIdsForUser(mediaIds, userId);
    const mediaById = new Map(mediaRows.map(media => [media.id, media]));
    const resolved = await Promise.all(content.map(item => this.resolveContentItemSafely(item, purpose, mediaById, userId, videoMode)));

    return resolved.filter((item): item is LLMInputContentItem => item !== null);
  }

  async storeStructuredMedia(value: unknown, context: ContentMediaContext): Promise<unknown> {
    const stored = await this.transformStructured(value, async (candidate, path) => {
      const mediaIndex = this.stablePathIndex(path);

      const inputType = providerMediaType(candidate);
      if (inputType) {
        const field = inputType === 'image' ? 'image_url' : 'audio_url';
        const { [field]: url, ...metadata } = candidate;

        if (typeof url === 'string') {
          const media = await this.persistBinaryMedia(
            inputType, url, this.defaultMimeType(inputType), context, mediaIndex,
          );

          const type = metadata.type ?? (inputType === 'image' ? 'video_read_frame' : 'video_read_audio');
          return { ...metadata, type, mediaId: media.id };
        }

        if (typeof candidate.mediaId === 'string') {
          await this.requireOwnedMedia(candidate.mediaId, context.userId, inputType);
          return candidate;
        }
      }
      if (this.isResolvedStructuredMedia(candidate)) {
        const storedItem = await this.storeContentItem(
          candidate as unknown as ResolvedMediaContentItem,
          context,
          mediaIndex,
        );

        return storedItem as unknown as JsonObject;
      }
      if (this.isCanonicalStructuredMedia(candidate)) {
        await this.requireOwnedMedia(String(candidate.mediaId), context.userId, candidate.type as MediaType);

        return candidate;
      }

      return undefined;
    });
    this.assertDurableStructuredMedia(stored);

    return stored;
  }

  async resolveStructuredMedia(value: unknown, purpose: ContentMediaResolutionPurpose, userId?: string): Promise<unknown> {
    const resolved = await this.transformStructured(value, async candidate => {
      const inputType = providerMediaType(candidate);
      if (inputType && typeof candidate.mediaId === 'string') {
        // Legacy receipts also require the independently authenticated containing record's owner.
        if (!userId) throw new ContentMediaStorageError('An authenticated owner is required to resolve stored input media');

        const { mediaId, ...metadata } = candidate;
        const media = await this.requireOwnedMedia(mediaId, userId, inputType);
        const resolvedItem = await this.resolveMedia(media, purpose);
        const field = inputType === 'image' ? 'image_url' : 'audio_url';

        if (metadata.type === 'video_read_frame' || metadata.type === 'video_read_audio') {
          delete metadata.type;
        }

        return { ...metadata, [field]: resolvedItem.url };
      }
      if (this.isCanonicalStructuredMedia(candidate)) {
        const mediaId = String(candidate.mediaId);
        const media = userId === undefined
          ? await this.mediaRepository.findById(mediaId)
          : await this.mediaRepository.findByIdForUser(mediaId, userId);

        if (media?.status !== "ready" || media.type !== candidate.type) {
          return OMIT_STRUCTURED_VALUE;
        }

        // A music tool receipt can be replayed on a text-only model. Only an explicit
        // audio attachment should send the recording back through the model input path.
        if (purpose === 'model_input' && media.type === 'audio' && media.metadata?.music === true) {
          return { type: 'audio', mediaId: media.id };
        }

        if (purpose === 'model_input' && media.type === 'image' && media.mimeType === 'image/gif') {
          return this.animatedGifModelInput(media);
        }

        if (purpose === 'model_input' && media.type === 'file') {
          return {
            type: 'file',
            mediaId: media.id,
            fileName: media.fileName,
            mimeType: media.mimeType,
            fileSize: media.fileSize,
          };
        }

        const resolved = await this.resolveMedia(media, purpose) as unknown as JsonObject;
        if (purpose === 'delivery' && media.type === 'image' && media.generationModel) {
          return { ...resolved, generationModel: media.generationModel };
        }
        return resolved;
      }

      return undefined;
    });

    return resolved === OMIT_STRUCTURED_VALUE ? null : resolved;
  }

  async storeDisplayMedia(
    display: ToolInvocationDisplayValue | undefined,
    context: ContentMediaContext,
  ): Promise<ToolInvocationDisplayValue | undefined> {
    if (!display)
      return undefined;

    try {
      return {
        ...display,
        value: await this.storeStructuredMedia(display.value, {
          ...context,
          required: false,
          origin: context.origin ?? "tool_output",
          listed: context.listed ?? false,
        }),
      };
    } catch (error) {
      if (!this.isOptionalDisplayMediaFailure(error))
        throw error;

      const reason = error instanceof AppError && error.code === "invalid_media"
        ? "invalid_media"
        : "storage_unavailable";
      this.loggerService.warn("[ContentMediaService] Optional display media could not be stored", {
        category: reason,
      });

      return { ...display, value: { unavailable: { reason } } };
    }
  }

  async resolveDisplayMedia(
    display: ToolInvocationDisplayValue | undefined,
    purpose: ContentMediaResolutionPurpose = "delivery",
    userId?: string,
  ): Promise<ToolInvocationDisplayValue | undefined> {
    if (!display)
      return undefined;

    return { ...display, value: await this.resolveStructuredMedia(display.value, purpose, userId) };
  }

  assertDurableContent(content: ContentItem[]): void {
    for (const item of content) {
      if (this.isCanonicalMediaItem(item)) {
        if (!item.mediaId || "url" in item || "bucket" in item || "key" in item) {
          throw new ContentMediaStorageError("Canonical media must contain only a media ID");
        }
      }
      if (item.type === "tool_invocation") {
        this.assertDurableStructuredMedia(item.displayArguments?.value);
        this.assertDurableStructuredMedia(item.displayResult?.value);
      }
    }
  }

  assertDurableStructuredMedia(value: unknown): void {
    if (Array.isArray(value)) {
      value.forEach(entry => this.assertDurableStructuredMedia(entry));

      return;
    }

    if (!this.isPlainObject(value))
      return;

    if (hasInlineProviderMedia(value) || this.isResolvedStructuredMedia(value)) {
      throw new ContentMediaStorageError("Inline structured media cannot be persisted");
    }
    if (this.isCanonicalStructuredMedia(value) &&
      ("url" in value || "image_url" in value || "audio_url" in value || "bucket" in value || "key" in value)) {
      throw new ContentMediaStorageError("Canonical structured media must contain only a media ID");
    }

    Object.values(value).forEach(entry => this.assertDurableStructuredMedia(entry));
  }

  private async storeContentItem(
    item: MessageContentInput,
    context: ContentMediaContext,
    index: number,
  ): Promise<ContentItem> {
    if (this.isCanonicalMediaItem(item)) {
      const media = await this.requireOwnedMedia(item.mediaId, context.userId, item.type);
      if (context.scope === 'trigger' && item.type === 'audio') {
        if (media.fileSize > (context.maxAudioUploadBytes ?? this.maximumInputMediaBytes())) {
          throw new AppError(413, 'This recording exceeds the selected model’s input limit.', { code: 'media_audio_too_large' });
        }
        if (context.audioEndSeconds && media.duration && context.audioEndSeconds > media.duration + 0.05) {
          throw new AppError(422, 'Select a range inside this recording.', { code: 'invalid_audio_range' });
        }
      }
      if (context.scope === 'trigger' && item.type === 'video'
        && media.fileSize > (context.maxVideoUploadBytes ?? this.maximumInputMediaBytes())) {
        throw new AppError(413, 'This video exceeds the selected model’s input limit.', { code: 'media_video_too_large' });
      }
      if (media.metadata?.kind === 'image_edit_mask') {
        throw new AppError(422, 'Attach the original image and supply its painted selection separately.', { code: 'image_edit_invalid_mask' });
      }

      // A client submitting media cannot copy a trusted selection annotation from another message.
      if (item.type === 'image' && item.editMaskMediaId !== undefined) {
        const { editMaskMediaId: _editMaskMediaId, ...source } = item;
        return source;
      }
      return item;
    }
    if (this.isResolvedMediaItem(item)) {
      const media = await this.persistBinaryMedia(
        item.type,
        item.url,
        this.defaultMimeType(item.type),
        context,
        index,
      );

      return { type: item.type, mediaId: media.id, contentItemId: item.contentItemId } as MediaContentItem;
    }

    if (item.type !== "tool_invocation")
      return item;

    return {
      ...item,
      displayArguments: await this.storeDisplayMedia(item.displayArguments, {
        ...context,
        scope: `${context.scope}/tool-${this.safeSegment(item.toolInvocationId)}/arguments`,
      }),
      displayResult: await this.storeDisplayMedia(item.displayResult, {
        ...context,
        scope: `${context.scope}/tool-${this.safeSegment(item.toolInvocationId)}/result`,
      }),
    };
  }

  private async persistBinaryMedia(
    type: MediaType,
    input: string | Uint8Array,
    defaultMimeType: string,
    context: ContentMediaContext,
    index: number,
  ): Promise<Media> {
    this.requireStorage(context);

    try {
      const generatedVideoLimit = type === "video" && context.origin === "generated"
        ? context.maximumGeneratedVideoBytes ?? this.configService.getOptionalNumber("objectStorage.maxGeneratedVideoBytes") ?? 128 * 1024 ** 2
        : undefined;
      const { buffer, mimeType: declaredMimeType } = await this.readBinaryMedia(
        input, defaultMimeType, context.abortSignal, generatedVideoLimit,
      );
      context.abortSignal?.throwIfAborted();
      const format = await this.mediaFormatPolicy.validate(type, declaredMimeType, buffer);
      const contentHash = this.hashBuffer(buffer);
      const now = new Date();
      const media = await this.mediaUploadService.store({
        userId: context.userId,
        type,
        mimeType: format.mimeType,
        buffer,
        contentHash,
        extension: format.extension,
        path: this.buildPath(context),
        fileName: `${index}-${contentHash}`,
        contentDisposition: type === "document"
          ? `attachment; filename="gaia-document.${format.extension}"`
          : "inline",
        origin: this.resolveOrigin(context),
        metadata: null,
        duration: null,
        resolution: null,
        prompt: null,
        generationModel: null,
        listedAt: this.shouldList(context) ? now : null,
        referenceState: context.requiresReference || context.messageId || context.runId ? "pending_reference" : "independent",
        abortSignal: context.abortSignal,
      });

      if (media.referenceState === "pending_reference") {
        this.metricsService?.incrementCounter("media_pending_registration_total", 1, {
          origin: media.origin,
        });
      }

      return media;
    } catch (cause) {
      if (context.abortSignal?.aborted)
        throw context.abortSignal.reason;
      if (cause instanceof Error && cause.name === "AbortError")
        throw cause;

      if (cause instanceof InvalidMediaFormatError) {
        throw new AppError(422, cause.message, { code: cause.code, cause, expose: true });
      }

      throw this.toStorageError(cause);
    }
  }

  private async resolveContentItemSafely(
    item: ContentItem,
    purpose: ContentMediaResolutionPurpose,
    mediaById: Map<string, Media>,
    userId?: string,
    videoMode?: 'defer' | 'history',
  ): Promise<LLMInputContentItem | null> {
    try {
      if (this.isCanonicalMediaItem(item)) {
        if (purpose === 'model_input' && item.type === 'file')
          return null;

        const media = mediaById.get(item.mediaId);

        if (media?.status !== "ready" || media.type !== item.type) {
          throw new ContentMediaStorageError("Stored media is unavailable");
        }
        if (purpose === 'model_input' && media.type === 'image' && (media.mimeType === 'image/gif' || media.metadata?.kind === 'image_edit_mask'))
          return null;

        if (purpose === 'model_input' && userId && item.type === 'audio') {
          if (videoMode === 'defer') {
            return { type: 'audio', mediaId: media.id, contentItemId: item.contentItemId, durationSeconds: media.duration ?? undefined };
          }
          if (videoMode === 'history' && media.fileSize > this.maximumInputMediaBytes()) {
            return { type: 'text', text: '[Earlier audio exceeds this model’s file size limit. Refer to prior findings.]' };
          }
        }
        if (purpose === 'model_input' && userId && item.type === 'video') {
          if (videoMode === 'defer') {
            const maximum = videoUploadLimit(this.configService.getOptionalNumber('objectStorage.maxVideoUploadBytes'));
            if (media.mimeType !== 'video/mp4' || media.fileSize > maximum) {
              throw new ContentMediaStorageError('Video is not available for chat.');
            }
            return { type: 'video', mediaId: media.id, contentItemId: item.contentItemId, sourceBytes: media.fileSize };
          }
          if (videoMode === 'history' && media.fileSize > this.maximumInputMediaBytes()) {
            return { type: 'text', text: '[Earlier video exceeds the file size limit for this model. Use earlier replies for reported findings.]' };
          }
        }
        const resolved = { ...await this.resolveMedia(media, purpose), contentItemId: item.contentItemId };
        if (purpose === 'delivery' && userId && item.type === 'image' && item.editMaskMediaId && resolved.type === 'image') {
          const editSelection = await this.resolveSelectionPreview(media, mediaById.get(item.editMaskMediaId));
          if (editSelection) resolved.editSelection = editSelection;
        }
        return resolved;
      }

      if (item.type !== "tool_invocation")
        return item;

      return {
        ...item,
        displayArguments: await this.resolveDisplayMedia(item.displayArguments, purpose, userId),
        displayResult: await this.resolveDisplayMedia(item.displayResult, purpose, userId),
      };
    } catch (error) {
      if (purpose === "model_input")
        throw error;

      this.loggerService.warn("[ContentMediaService] Stored media is currently unavailable", {
        contentType: item.type,
        category: "storage_unavailable",
      });

      return this.isCanonicalMediaItem(item) ? null : item;
    }
  }

  private async resolveSelectionPreview(source: Media, mask?: Media): Promise<ImageEditSelectionPreview | undefined> {
    if (!isEditMaskForSource(mask, source)) return undefined;
    try {
      const { url, expiresAt } = await this.mediaDeliveryService.createDeliveryUrl(mask);
      return { maskMediaId: mask.id, maskUrl: url, maskUrlExpiresAt: expiresAt.toISOString() };
    } catch {
      this.loggerService.warn('[ContentMediaService] Painted selection preview is unavailable');
      return undefined;
    }
  }

  private async resolveMedia(
    media: Media,
    purpose: ContentMediaResolutionPurpose,
  ): Promise<ResolvedMediaContentItem> {
    if (purpose === "delivery") {
      const delivery = await this.mediaDeliveryService.createDeliveryUrl(media);

      return {
        type: media.type,
        mediaId: media.id,
        url: delivery.url,
        urlExpiresAt: delivery.expiresAt.toISOString(),
        fileName: media.fileName,
        mimeType: media.mimeType,
        fileSize: media.fileSize,
      } as ResolvedMediaContentItem;
    }
    if (media.type === "file") {
      throw new ContentMediaStorageError("Workspace artifacts cannot be used as model input");
    }

    const buffer = await this.objectStorage.getObject({ key: media.key, bucket: media.bucket });
    this.assertInputMediaSize(buffer.length);

    return {
      type: media.type,
      mediaId: media.id,
      url: `data:${media.mimeType};base64,${buffer.toString("base64")}`,
    } as ResolvedMediaContentItem;
  }

  private async requireOwnedMedia(mediaId: string, userId: string, type: MediaType): Promise<Media> {
    const media = await this.mediaRepository.findByIdForUser(mediaId, userId);

    if (media?.status !== "ready" || media.type !== type) {
      throw new ContentMediaStorageError("Media is unavailable or not owned by the current user");
    }

    return media;
  }

  private async transformStructured(
    value: unknown,
    transformObject: (value: JsonObject, path: string) => Promise<StructuredTransformResult>,
    path = "$",
  ): Promise<unknown | typeof OMIT_STRUCTURED_VALUE> {
    if (Array.isArray(value)) {
      const entries = await Promise.all(
        value.map((entry, index) => this.transformStructured(entry, transformObject, `${path}[${index}]`)),
      );

      return entries.filter(entry => entry !== OMIT_STRUCTURED_VALUE);
    }

    if (!this.isPlainObject(value))
      return value;

    const transformed = await transformObject(value, path);

    if (transformed !== undefined)
      return transformed;

    const entries = await Promise.all(Object.entries(value).map(async ([key, entry]) => [
      key,
      await this.transformStructured(entry, transformObject, `${path}.${key}`),
    ] as const));

    return Object.fromEntries(entries.filter(([, entry]) => entry !== OMIT_STRUCTURED_VALUE));
  }

  private requireStorage(context: ContentMediaContext): void {
    if (!this.storageEnabled()) {
      throw new ContentMediaStorageError(
        context.required === false ? "Optional media storage is unavailable" : undefined,
      );
    }
  }

  private storageEnabled(): boolean {
    return this.configService.getBoolean("objectStorage.enabled");
  }

  private resolveOrigin(context: ContentMediaContext): MediaOrigin {
    return context.origin ?? (context.messageId ? "conversation_attachment" : "uploaded");
  }

  private shouldList(context: ContentMediaContext): boolean {
    if (context.listed !== undefined)
      return context.listed;

    return this.resolveOrigin(context) !== "tool_output" && this.resolveOrigin(context) !== "realtime_audio";
  }

  private buildPath(context: ContentMediaContext): string {
    const segments = ["users", this.safeSegment(context.userId)];

    if (context.conversationId)
      segments.push("conversations", this.safeSegment(context.conversationId));
    if (context.runId)
      segments.push("runs", this.safeSegment(context.runId));
    if (context.messageId)
      segments.push("messages", this.safeSegment(context.messageId));

    segments.push(this.safeSegment(context.scope));

    return segments.join("/");
  }

  private async readBinaryMedia(
    value: string | Uint8Array, defaultMimeType: string, abortSignal?: AbortSignal, generatedVideoLimit?: number,
  ) {
    abortSignal?.throwIfAborted();
    if (value instanceof Uint8Array) {
      if (generatedVideoLimit === undefined) {
        this.assertInputMediaSize(value.byteLength);
      } else if (value.byteLength > generatedVideoLimit) {
        throw new ContentMediaStorageError("Generated video exceeds its size limit");
      }

      return { buffer: Buffer.from(value), mimeType: defaultMimeType };
    }

    const parsed = this.parseDataUrl(value);

    if (parsed) {
      const buffer = this.decodeBase64(parsed.base64);
      this.assertInputMediaSize(buffer.length);

      return { buffer, mimeType: parsed.mimeType };
    }

    if (/^https?:\/\//i.test(value)) {
      return generatedDownload(() => this.remoteMediaFetcher.fetch(value, {
        defaultMimeType,
        maximumBytes: this.maximumInputMediaBytes(),
        timeoutMs: this.configService.getOptionalNumber("objectStorage.mediaFetchTimeoutMs") ?? 30_000,
        abortSignal,
      }));
    }

    const buffer = this.decodeBase64(value);
    this.assertInputMediaSize(buffer.length);

    return { buffer, mimeType: defaultMimeType };
  }

  private assertInputMediaSize(sizeBytes: number): void {
    const maximumBytes = this.maximumInputMediaBytes();

    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0 || sizeBytes > maximumBytes) {
      throw new ContentMediaStorageError("Input media exceeds the configured size limit");
    }
  }

  private maximumInputMediaBytes(): number {
    return this.configService.getOptionalNumber("objectStorage.maxInputMediaBytes")
      ?? 25 * 1024 * 1024;
  }

  private toStorageError(cause: unknown): ContentMediaStorageError {
    return cause instanceof ContentMediaStorageError
      ? cause
      : new ContentMediaStorageError(undefined, { cause });
  }

  private isOptionalDisplayMediaFailure(error: unknown): boolean {
    return error instanceof ContentMediaStorageError
      || (error instanceof AppError && error.code === "invalid_media");
  }

  private parseDataUrl(value: string): ParsedDataUrl | null {
    if (!value.startsWith("data:"))
      return null;

    const separator = value.indexOf(",");

    if (separator < 0)
      return null;

    const metadata = value.slice(5, separator);

    if (!metadata.endsWith(";base64"))
      return null;

    const mimeType = metadata.slice(0, -7);

    return mimeType ? { mimeType, base64: value.slice(separator + 1) } : null;
  }

  private decodeBase64(value: string): Buffer {
    const padding = base64Padding(value);

    // A repeated four-character capture can exhaust V8's regexp stack on
    // valid multi-megabyte images. Validate the alphabet and padding separately.
    if (!value || value.length % 4 !== 0
      || /[^A-Za-z0-9+/]/.test(value.slice(0, value.length - padding))) {
      throw new InvalidMediaFormatError("The supplied media data is not valid base64");
    }

    return Buffer.from(value, "base64");
  }

  private isCanonicalMediaItem(value: MessageContentInput | ContentItem): value is MediaContentItem {
    return (value.type === "image" || value.type === "audio" || value.type === "video" || value.type === "document"
      || value.type === "file")
      && "mediaId" in value && typeof value.mediaId === "string" && !("url" in value);
  }

  private isResolvedMediaItem(value: MessageContentInput): value is ResolvedMediaContentItem {
    return (value.type === "image" || value.type === "audio" || value.type === "video" || value.type === "document"
      || value.type === "file")
      && "url" in value && (typeof value.url === "string" || value.url instanceof Uint8Array);
  }

  private animatedGifModelInput(media: Media): JsonObject {
    return {
      type: 'image',
      mediaId: media.id,
      fileName: media.fileName,
      mimeType: media.mimeType,
      fileSize: media.fileSize,
      displayedToUser: true,
      note: 'Animated GIF saved and shown in the chat. Pixel data is withheld because animated GIF is not a model image input.',
    };
  }

  private isCanonicalStructuredMedia(value: JsonObject): boolean {
    return (value.type === "image" || value.type === "audio" || value.type === "video" || value.type === "document"
      || value.type === "file")
      && typeof value.mediaId === "string";
  }

  private isResolvedStructuredMedia(value: JsonObject): boolean {
    return (value.type === "image" || value.type === "audio" || value.type === "video" || value.type === "document"
      || value.type === "file")
      && (typeof value.url === "string" || value.url instanceof Uint8Array);
  }

  private isPlainObject(value: unknown): value is JsonObject {
    if (!value || typeof value !== "object" || ArrayBuffer.isView(value) || value instanceof Date)
      return false;

    const prototype = Object.getPrototypeOf(value);

    return prototype === Object.prototype || prototype === null;
  }

  private hashBuffer(value: Buffer): string {
    return createHash("sha256").update(value).digest("hex");
  }

  private stablePathIndex(path: string): number {
    return Number.parseInt(createHash("sha256").update(path).digest("hex").slice(0, 8), 16);
  }

  private safeSegment(value: string): string {
    return value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 160) || "unknown";
  }

  private defaultMimeType(type: MediaType): string {
    if (type === "image")
      return "image/png";
    if (type === "audio")
      return "audio/mpeg";
    if (type === "video")
      return "video/mp4";

    return "application/octet-stream";
  }
}
