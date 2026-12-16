import { inject, injectable } from 'inversify';
import type { Response } from 'express';
import CoreTypes from '../../../../di/types.js';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { SharedTypes } from '../../../../../../shared/di/types.js';
import type { NotificationAppService, CreateSharedNotificationInput } from '../../../../../../shared/application/services/notifications/NotificationAppService.js';
import { musicRequest } from '../../../../../domain/models/media/MusicRequest.js';
import { MusicGenerationFailure } from '../../../../../domain/ports/ai/music/MusicGenerationProvider.js';
import type { MusicAppService } from '../../../../../application/services/media/MusicAppService.js';
import type { MediaDeliveryService } from '../../../../../application/services/media/MediaDeliveryService.js';
import { MediaMapper } from '../../../../../application/mappers/media/MediaMapper.js';
import type { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';

@injectable()
export class MusicController {
  constructor(
    @inject(CoreTypes.MusicAppService) private readonly music: MusicAppService,
    @inject(CoreTypes.MediaDeliveryService) private readonly delivery: MediaDeliveryService,
    @inject(SharedTypes.NotificationAppService) private readonly notifications: NotificationAppService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
  ) {}

  listModels(res: Response) {
    const models = this.music.models();
    res.status(200).json({ models, defaultModel: models[0]?.id ?? '' });
  }

  async generate(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    if (!userId) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const parsed = musicRequest.safeParse(req.body);
    if (!parsed.success || (req.query.delivery !== undefined && req.query.delivery !== 'library')) {
      res.status(400).json({ error: 'Invalid music generation options. Choose at most one source.' });
      return;
    }

    const library = req.query.delivery === 'library';
    const cancellation = new AbortController();
    const disconnect = () => { if (!res.writableEnded) cancellation.abort(); };
    req.once('aborted', disconnect);
    res.once('close', disconnect);
    let saved = false;
    let notified = false;
    try {
      const track = await this.music.generate(userId, parsed.data, library ? undefined : cancellation.signal);
      saved = true;
      notified = library && await this.notify({
        userId, type: 'media.music_saved', title: 'Music saved', preview: parsed.data.prompt.slice(0, 160),
        sourceType: 'media', sourceId: track.id,
        action: { type: 'open_url', label: 'Listen', href: '/library?music=' + encodeURIComponent(track.id) },
      });
      if (!cancellation.signal.aborted) {
        const item = MediaMapper.toDto(track, await this.delivery.createDeliveryUrl(track));
        res.json({ media: [item], completionNotified: notified });
      }
    } catch (error) {
      const failure = error instanceof MusicGenerationFailure ? error :
        new MusicGenerationFailure('music_generation_failed', 502, saved
          ? 'Music saved. Open the library to listen.' : 'Music generation could not be confirmed. Check the library before retrying.', true);
      if (library && !saved) {
        notified = await this.notify({
          userId, type: 'media.music_failed', title: 'Music generation needs attention', preview: failure.message,
          action: { type: 'open_url', label: 'Open library', href: '/library' },
        });
      }
      if (!cancellation.signal.aborted) {
        res.status(failure.status).json({
          error: failure.message, code: failure.code, uncertain: failure.uncertain, completionNotified: notified,
        });
      }
    } finally {
      req.off('aborted', disconnect);
      res.off('close', disconnect);
    }
  }

  private async notify(input: CreateSharedNotificationInput) {
    try {
      await this.notifications.createNotification(input);
      return true;
    } catch {
      this.logger.warn('Could not deliver the music completion notification');
      return false;
    }
  }
}
