import { inject, injectable } from "inversify";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { ImageAppService } from "../../../../../application/services/media/ImageAppService.js";
import CoreTypes from "../../../../di/types.js";
import { ImageGenerationRequestSchema } from "../../requests/images/ImageGenerationRequestSchema.js";
import { ImageGenerationDto } from "../../../../../application/dtos/images/requests/ImageGenerationDto.js";
import { Response } from "express";
import { AuthenticatedRequest } from "../../../../../../shared/types/authTypes.js";
import { AppError } from "../../../../../../shared/types/errorTypes.js";
import { ContentMediaStorageError } from "../../../../../domain/errors/ContentMediaStorageError.js";
import { AIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";

@injectable()
export class ImagesController {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ImageAppService) private readonly imageAppService: ImageAppService
  ) {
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
        { size: requestBody.size, quality: requestBody.quality, background: requestBody.background,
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
