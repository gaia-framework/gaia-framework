import { inject, injectable } from 'inversify';
import { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../di/types.js';
import { Response } from 'express';
import { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { VideoGenerationRequestSchema } from '../../requests/videos/VideoGenerationRequestSchema.js';
import { VideoGenerationDto } from '../../../../../application/dtos/videos/requests/VideoGenerationDto.js';
import { VideoAppService } from '../../../../../application/services/media/VideoAppService.js';
import { VideoGenerationFailure } from '../../../../../domain/models/videos/VideoGenerationRequest.js';

@injectable()
export class VideosController {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.VideoAppService) private readonly videoAppService: VideoAppService,
  ) {}

  async generateVideoFromPrompt(req: AuthenticatedRequest, res: Response) {
    const cancellation = new AbortController();
    const disconnected = () => {
      if (!res.writableEnded) {
        cancellation.abort();
      }
    };
    req.on('aborted', disconnected);
    res.on('close', disconnected);
    try {
      const result = VideoGenerationRequestSchema.safeParse({
        ...req.body,
      });
      if (!result.success) {
        res
          .status(400)
          .json({ error: 'Invalid request data: video generation options are invalid.' });
        return;
      }

      const requestBody: VideoGenerationDto = result.data;
      const { prompt, model, ...options } = requestBody;
      const userId = req.userId;

      if (!userId) {
        res.status(401).json({ error: 'Unauthorized: Missing userId' });
        return;
      }

      const response = await this.videoAppService.generateVideo(
        userId,
        prompt,
        model,
        options,
        cancellation.signal,
      );
      if (cancellation.signal.aborted) {
        return;
      }
      res.json({ videos: response.urls, media: response.media });
    } catch (error) {
      if (cancellation.signal.aborted) {
        return;
      }
      if (error instanceof VideoGenerationFailure) {
        res
          .status(error.status)
          .json({ error: error.message, code: error.code, uncertain: error.uncertain });
        return;
      }
      this.loggerService.error('Video generation request failed', {
        category: 'video_generation_failed',
      });
      res.status(502).json({
        error: 'Video generation failed',
        code: 'video_generation_failed',
      });
    } finally {
      req.off('aborted', disconnected);
      res.off('close', disconnected);
    }
  }
}
