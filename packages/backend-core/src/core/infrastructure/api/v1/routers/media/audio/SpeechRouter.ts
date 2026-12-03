import { NextFunction, Request, Response, Router } from 'express';
import { inject, injectable } from 'inversify';
import { SpeechController } from '../../../controllers/media/SpeechController.js';
import multer from 'multer';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware.js';
import CoreTypes from '../../../../../di/types.js';
import { ConfigService } from '@gaia-framework/config';

@injectable()
export class SpeechRouter {
  public router: Router;

  constructor(
    @inject(CoreTypes.SpeechController) private readonly speechController: SpeechController,
    @inject(CoreTypes.AuthMiddleware) private readonly authMiddleware: AuthMiddleware,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {
    this.router = Router();
    this.initializeRoutes();
  }

  private initializeRoutes() {
    const upload = multer({
      storage: multer.memoryStorage(),
      limits: {
        fileSize: this.configService.getNumber('ai.speech.transcription.maxUploadBytes'),
        files: 1,
        fields: 9,
        fieldSize: 393_216,
        parts: 11,
      },
    }).fields([{ name: 'audio', maxCount: 1 }, { name: 'file', maxCount: 1 }]);

    this.router.post('/tts/synthesize', this.authMiddleware.authenticate, (req, res) => this.speechController.synthesize(req, res));
    this.router.get('/translation/capabilities', this.authMiddleware.authenticate, (req, res) => this.speechController.translationCapabilities(req, res));
    this.router.get('/stt/capabilities', this.authMiddleware.authenticate, (req, res) => this.speechController.capabilities(req, res));
    this.router.post(
      '/stt/recognize',
      this.authMiddleware.authenticate,
      (req, res, next) => upload(req, res, error => this.handleUpload(error, req, res, next)),
      (req, res) => this.speechController.recognize(req, res),
    );
  }

  private handleUpload(
    error: unknown,
    _req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    if (!error) {
      next();
      return;
    }
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({
        error: 'Speech audio exceeds the configured upload limit.',
        code: 'speech_input_too_large',
        retryable: false,
      });
      return;
    }
    res.status(400).json({
      error: 'Invalid speech audio upload.',
      code: 'speech_upload_invalid',
      retryable: false,
    });
  }
}
