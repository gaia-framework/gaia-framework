import { ResumableMediaUploads } from '../../../../../application/services/media/ResumableMediaUploads.js';
import { optional } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from "inversify";
import type { Response } from "express";
import type { MediaOrigin, MediaType } from "../../../../../domain/models/media/Media.js";
import type { MediaAppService } from "../../../../../application/services/media/MediaAppService.js";
import type { AuthenticatedRequest } from "../../../../../../shared/types/authTypes.js";
import { AppError } from "../../../../../../shared/types/errorTypes.js";
import CoreTypes from "../../../../di/types.js";

const MEDIA_TYPES = new Set<MediaType>(["image", "audio", "video", "document", "file"]);
const MEDIA_ORIGINS = new Set<MediaOrigin>([
  "uploaded",
  "generated",
  "conversation_attachment",
  "connected_device",
  "workspace_artifact",
  "tool_output",
  "realtime_audio",
]);

@injectable()
export class MediaController {
  private readonly uploads: ResumableMediaUploads;

  constructor(
    @inject(CoreTypes.MediaAppService) private readonly mediaAppService: MediaAppService,
    @inject(CoreTypes.ConfigService) @optional() config?: ConfigService,
  ) {
    this.uploads = new ResumableMediaUploads(mediaAppService, config);
  }

  async uploadRecording(req: AuthenticatedRequest, res: Response, action: 'begin' | 'part' | 'complete') {
    if (!req.userId) return this.respondError(res, new AppError(401, 'Unauthorized.'));
    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.once('close', cancel);
    try {
      const id = String(req.params.uploadId);
      if (action === 'begin') {
        res.json(await this.uploads.begin(req.userId, req.body));
      } else if (action === 'part') {
        await this.uploads.put(req.userId, id, Number(req.params.index), req.body);
        res.status(204).end();
      } else {
        const media = await this.uploads.complete(req.userId, id, controller.signal);
        if (!controller.signal.aborted) res.status(201).json(media);
      }
    } catch (error) {
      if (!controller.signal.aborted) this.respondError(res, error);
    } finally {
      res.off('close', cancel);
    }
  }

  async listMedia(req: AuthenticatedRequest, res: Response): Promise<void> {
    const userId = req.userId;

    if (!userId)
      return this.respondError(res, new AppError(401, "Unauthorized.", { code: "unauthorized" }));

    try {
      const rawLimit = Number(req.query.limit ?? 50);
      const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(200, rawLimit)) : 50;
      const type = this.optionalEnum(this.singleQuery(req.query.type), MEDIA_TYPES, "type");
      const origin = this.optionalEnum(this.singleQuery(req.query.origin), MEDIA_ORIGINS, "origin");
      const sort = this.optionalEnum(
        this.singleQuery(req.query.sort),
        new Set(["newest", "oldest"] as const),
        "sort",
      ) ?? "newest";
      const result = await this.mediaAppService.listMedia(userId, {
        cursor: this.singleQuery(req.query.cursor),
        query: this.singleQuery(req.query.query),
        type,
        origin,
        sort,
        limit,
      });
      res.json(result);
    } catch (error) {
      this.respondError(res, error);
    }
  }

  async getMedia(req: AuthenticatedRequest, res: Response): Promise<void> {
    await this.respondWithMedia(req, res, id => this.mediaAppService.getMedia(id, req.userId!));
  }

  async uploadVideo(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { userId, file } = req;
    if (!userId)
      return this.respondError(res, new AppError(401, 'Unauthorized.', { code: 'unauthorized' }));
    if (!file)
      return this.respondError(res, new AppError(400, 'Upload one MP4 file.', { code: 'invalid_media_upload' }));

    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.once('close', cancel);

    try {
      const media = await this.mediaAppService.uploadVideo(userId, {
        path: file.path,
        size: file.size,
        fileName: file.originalname,
      }, controller.signal);
      if (!controller.signal.aborted)
        res.status(201).json(media);
    } catch (error) {
      if (!controller.signal.aborted)
        this.respondError(res, error);
    } finally {
      res.off('close', cancel);
    }
  }

  async uploadImage(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { userId, file } = req;
    if (!userId)
      return this.respondError(res, new AppError(401, 'Unauthorized.', { code: 'unauthorized' }));
    if (!file)
      return this.respondError(res, new AppError(400, 'Upload one image file.', { code: 'invalid_media_upload' }));

    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.once('close', cancel);

    try {
      const media = await this.mediaAppService.uploadImage(userId, {
        bytes: file.buffer,
        mimeType: file.mimetype,
        fileName: file.originalname,
      }, controller.signal);
      if (!controller.signal.aborted)
        res.status(201).json(media);
    } catch (error) {
      if (!controller.signal.aborted)
        this.respondError(res, error);
    } finally {
      res.off('close', cancel);
    }
  }

  async downloadImage(req: AuthenticatedRequest, res: Response): Promise<void> {
    return this.downloadOriginal(req, res, 'image');
  }

  async downloadAudio(req: AuthenticatedRequest, res: Response): Promise<void> {
    return this.downloadOriginal(req, res, 'audio');
  }

  private async downloadOriginal(req: AuthenticatedRequest, res: Response, kind: 'image' | 'audio'): Promise<void> {
    if (!req.userId)
      return this.respondError(res, new AppError(401, 'Unauthorized.', { code: 'unauthorized' }));

    const controller = new AbortController();

    const cancel = () => {
      if (!res.writableEnded)
        controller.abort();
    };

    res.once('close', cancel);

    try {
      const image = await (kind === 'image' ? this.mediaAppService.downloadImage(req.params.id as string, req.userId, controller.signal)
        : this.mediaAppService.downloadAudio(req.params.id as string, req.userId, controller.signal));

      if (controller.signal.aborted)
        return;

      res.setHeader('Content-Type', image.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${image.fileName}"`);
      res.setHeader('Content-Length', image.bytes.length);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(image.bytes);
    } catch (error) {
      if (!controller.signal.aborted)
        this.respondError(res, error);
    } finally {
      res.off('close', cancel);
    }
  }

  async listInLibrary(req: AuthenticatedRequest, res: Response): Promise<void> {
    await this.respondWithMedia(req, res, id => this.mediaAppService.setLibraryStatus(id, req.userId!, true));
  }

  async removeFromLibrary(req: AuthenticatedRequest, res: Response): Promise<void> {
    await this.respondWithMedia(req, res, id => this.mediaAppService.setLibraryStatus(id, req.userId!, false));
  }

  async deleteMedia(req: AuthenticatedRequest, res: Response): Promise<void> {
    const userId = req.userId;
    const id = req.params.id as string;

    if (!userId)
      return this.respondError(res, new AppError(401, "Unauthorized.", { code: "unauthorized" }));

    try {
      await this.mediaAppService.deleteMedia(id, userId);

      res.status(204).send();
    } catch (error) {
      this.respondError(res, error);
    }
  }

  private async respondWithMedia(
    req: AuthenticatedRequest,
    res: Response,
    action: (id: string) => Promise<unknown>,
  ): Promise<void> {
    if (!req.userId)
      return this.respondError(res, new AppError(401, "Unauthorized.", { code: "unauthorized" }));

    try {
      res.json(await action(req.params.id as string));
    } catch (error) {
      this.respondError(res, error);
    }
  }

  private respondError(res: Response, error: unknown): void {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ code: error.code, message: error.expose ? error.message : "Media request failed." });

      return;
    }

    res.status(500).json({ code: "media_request_failed", message: "Media request failed." });
  }

  private singleQuery(value: unknown): string | undefined {
    if (typeof value === "string")
      return value;

    return Array.isArray(value) && typeof value[0] === "string" ? value[0] : undefined;
  }

  private optionalEnum<T extends string>(
    value: string | undefined,
    allowed: ReadonlySet<T>,
    field: string,
  ): T | undefined {
    if (value === undefined)
      return undefined;
    if (allowed.has(value as T))
      return value as T;

    throw new AppError(400, `The media ${field} filter is invalid.`, { code: "invalid_media_filter" });
  }
}
