import express from 'express';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../../di/types.js';
import { MusicController } from '../../../controllers/media/MusicController.js';

@injectable()
export class MusicRouter {
  public router = express.Router();

  constructor(@inject(CoreTypes.MusicController) private readonly musicController: MusicController) {
    this.initializeRoutes();
  }

  initializeRoutes() {
    this.router.get('/models', (_req, res) => this.musicController.listModels(res));
    this.router.post('/', (req, res) => this.musicController.generate(req, res));
  }
}
