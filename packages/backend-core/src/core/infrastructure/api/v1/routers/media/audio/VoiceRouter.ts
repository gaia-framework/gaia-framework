import { Router } from 'express';
import { inject, injectable } from 'inversify';
import { VoiceController } from '../../../controllers/media/VoiceController.js';
import { ConfigService } from '@gaia-framework/config';
import { createVoiceCloneUpload } from './VoiceCloneUpload.js';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware.js';
import CoreTypes from '../../../../../di/types.js';

@injectable()
export class VoiceRouter {
  public router: Router;

  constructor(
    @inject(CoreTypes.VoiceController) private readonly voiceController: VoiceController,
    @inject(CoreTypes.AuthMiddleware) private readonly authMiddleware: AuthMiddleware,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {
    this.router = Router();
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.get('/', this.authMiddleware.authenticate, (req, res) =>
      this.voiceController.list(req, res),
    );
    this.router.get('/cloning', this.authMiddleware.authenticate, (req, res) =>
      this.voiceController.cloningCapabilities(req, res),
    );
    this.router.get('/mine', this.authMiddleware.authenticate, (req, res) =>
      this.voiceController.mine(req, res),
    );
    this.router.delete('/:id', this.authMiddleware.authenticate, (req, res) =>
      this.voiceController.deleteVoice(req, res),
    );
    this.router.post(
      '/clone',
      this.authMiddleware.authenticate,
      createVoiceCloneUpload(this.configService),
      (req, res) => this.voiceController.cloneVoice(req, res),
    );
  }
}
