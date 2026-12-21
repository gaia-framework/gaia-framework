import { mediaStage } from '../../../../../../shared/utils/diagnostics/MediaStages.js';
import { inject, injectable, optional } from 'inversify';
import { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../di/types.js';
import { Response } from 'express';
import { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { VideoGenerationRequestSchema } from '../../requests/videos/VideoGenerationRequestSchema.js';
import { VideoGenerationDto } from '../../../../../application/dtos/videos/requests/VideoGenerationDto.js';
import { VideoAppService } from '../../../../../application/services/media/VideoAppService.js';
import { VideoGenerationFailure } from '../../../../../domain/models/videos/VideoGenerationRequest.js';
import { SharedTypes } from '../../../../../../shared/di/types.js';
import type { CreateSharedNotificationInput, NotificationAppService } from '../../../../../../shared/application/services/notifications/NotificationAppService.js';

@injectable()
export class VideosController {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.VideoAppService) private readonly videoAppService: VideoAppService,
    @inject(SharedTypes.NotificationAppService) @optional() private readonly notifications?: NotificationAppService,
  ) {}

  async generateVideoFromPrompt(req: AuthenticatedRequest, res: Response) {
    const result = VideoGenerationRequestSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: 'Invalid request data: video generation options are invalid.' });
      return;
    }

    const userId = req.userId;
    if (!userId) {
      res.status(401).json({ error: 'Unauthorized: Missing userId' });
      return;
    }

    const requestBody: VideoGenerationDto = result.data;
    const { prompt, model, ...options } = requestBody;
    const libraryDelivery = req.query.delivery === 'library';
    const cancellation = new AbortController();
    const disconnected = () => {
      if (!res.writableEnded) {
        cancellation.abort();
      }
    };
    req.on('aborted', disconnected);
    res.on('close', disconnected);
    try {
      const response = await this.videoAppService.generateVideo(
        userId,
        prompt,
        model,
        options,
        libraryDelivery ? undefined : cancellation.signal,
      );
      const saved = response.media[0];
      const notified = libraryDelivery && saved && await this.notify({
        userId,
        type: 'media.video_saved',
        title: 'Video saved',
        preview: prompt.slice(0, 160),
        sourceType: 'media',
        sourceId: saved.id,
        action: { type: 'open_url', label: 'View video', href: '/library?video=' + encodeURIComponent(saved.id) },
      });
      if (!cancellation.signal.aborted) {
        res.json({ videos: response.urls, media: response.media, ...(notified && { completionNotified: true }) });
      }
    } catch (error) {
      const notified = libraryDelivery && await this.notify({
        userId,
        type: 'media.video_failed',
        title: 'Video generation needs attention',
        preview: error instanceof VideoGenerationFailure ? error.message : 'Video generation failed.',
        action: { type: 'open_url', label: 'Open library', href: '/library' },
      });
      const delivery = notified ? { completionNotified: true } : {};
      if (cancellation.signal.aborted) {
        return;
      }
      if (error instanceof VideoGenerationFailure) {
        res
          .status(error.status)
          .json({ error: error.message, code: error.code, uncertain: error.uncertain, ...delivery });
        return;
      }
      this.loggerService.error('Video generation request failed', {
        category: 'video_generation_failed',
      });
      res.status(502).json({
        error: 'Video generation failed',
        code: 'video_generation_failed',
        ...delivery,
      });
    } finally {
      req.off('aborted', disconnected);
      res.off('close', disconnected);
    }
  }

  private async notify(input: CreateSharedNotificationInput): Promise<boolean> {
    const notifications = this.notifications;
    if (!notifications) return false;
    try {
      await mediaStage('video', 'notification', () => notifications.createNotification(input));
      return true;
    } catch {
      this.loggerService.warn('Could not deliver the video completion notification');
      return false;
    }
  }
}
