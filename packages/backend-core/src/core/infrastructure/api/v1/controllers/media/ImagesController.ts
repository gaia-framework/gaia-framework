import { inject, injectable } from "inversify";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { ImageAppService } from "../../../../../application/services/media/ImageAppService.js";
import CoreTypes from "../../../../di/types.js";
import { ImageGenerationRequestSchema } from "../../requests/images/ImageGenerationRequestSchema.js";
import { ImageGenerationDto } from "../../../../../application/dtos/images/requests/ImageGenerationDto.js";
import { PreparedImageLayers } from '../../../../../application/services/media/PreparedImageLayers.js';
import { ImageSourceGenerationService } from '../../../../../application/services/media/ImageSourceGenerationService.js';
import { ImageEditingError } from '../../../../../domain/models/images/ImageEditing.js';
import { layerDocumentRequest } from '../../requests/images/ImageGenerationRequestSchema.js';
import { Response } from "express";
import { AuthenticatedRequest } from "../../../../../../shared/types/authTypes.js";
import { AppError } from "../../../../../../shared/types/errorTypes.js";
import { ContentMediaStorageError } from "../../../../../domain/errors/ContentMediaStorageError.js";
import { AIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";

@injectable()
export class ImagesController {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ImageAppService) private readonly imageAppService: ImageAppService,
    @inject(ImageSourceGenerationService) private readonly sourceImages?: ImageSourceGenerationService,
    @inject(PreparedImageLayers) private readonly preparedLayers?: PreparedImageLayers,
  ) {
  }

  async createLayerDocument(req: AuthenticatedRequest, res: Response) {
    const body = layerDocumentRequest.safeParse(req.body);
    if (!req.userId) return void res.status(401).json({ error: 'Authentication required.' });
    if (!body.success) return void res.status(400).json({ error: 'Choose a saved image.' });
    if (!this.sourceImages) return void res.status(503).json({ error: 'Image editing unavailable.' });
    const controller = new AbortController();
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', cancel);
    try {
      const { sourceMediaId } = body.data;
      const svg = 'layerDocumentId' in body.data
        ? await this.preparedLayers?.open(req.userId, sourceMediaId, body.data.layerDocumentId, controller.signal)
        : await this.sourceImages.createLayerDocument(
          req.userId, sourceMediaId, controller.signal, 'model' in body.data ? body.data : undefined,
        );
      if (!svg) throw new ImageEditingError('layers_unavailable', 'These layers are unavailable.', 404);
      res.set('Cache-Control', 'no-store').json({ svg });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof Error && error.name === 'TimeoutError') {
        res.status(504).json({ error: 'Preparing editable layers timed out.' });
      } else if (error instanceof ImageEditingError || error instanceof AIExecutionFailure || error instanceof AppError && error.expose) {
        res.status(error.statusCode).json({ error: error.message });
      } else {
        res.status(502).json({ error: 'Could not prepare editable layers.' });
      }
    } finally {
      res.off('close', cancel);
    }
  }

  async generateImagesFromPrompt(req: AuthenticatedRequest, res: Response) {
    const abort = new AbortController();
    const onClose = () => { if (!res.writableEnded) abort.abort(); };
    res.once('close', onClose);
    try {
      const result = ImageGenerationRequestSchema.safeParse({
        ...req.body,
      });
      if (!result.success) {
        res.status(400).json({ error: `Invalid request data: ${result.error}` });
        return;
      }

      const requestBody: ImageGenerationDto = result.data;
      const { prompt, model } = requestBody;
      const userId = req.userId;

      if (!userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      const response = await this.imageAppService.generateImages(userId, prompt, model, requestBody.numberOfImages,
        { operation: requestBody.operation, sourceMediaId: requestBody.sourceMediaId, size: requestBody.size, quality: requestBody.quality, background: requestBody.background,
          outputFormat: requestBody.outputFormat, outputCompression: requestBody.outputCompression,
          frameCount: requestBody.frameCount, frameDurationMs: requestBody.frameDurationMs, abortSignal: abort.signal });
      res.json({ images: response.urls, media: response.media });
    }
    catch (error: unknown) {
      this.loggerService.error("Image generation request failed", {
        category: "image_generation_failed",
      });
      if (error instanceof ContentMediaStorageError || error instanceof AIExecutionFailure) {
        res.status(error.statusCode).json({ error: error.message, code: error.code });
        return;
      }
      if (error instanceof AppError && error.expose) {
        res.status(error.statusCode).json({ error: error.message, code: error.code });
        return;
      }
      res.status(502).json({
        error: "Image generation failed",
        code: "image_generation_failed",
      });
    }
    finally { res.off('close', onClose); }
  }
}
