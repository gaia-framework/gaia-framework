import express from 'express';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../../di/types.js';
import { VideosController } from '../../../controllers/media/VideosController.js';

@injectable()
export class VideosRouter {
  public router = express.Router();

  constructor(@inject(CoreTypes.VideosController) private readonly videosController: VideosController) {
    this.initializeRoutes();
  }

  initializeRoutes() {
    this.router.post('/', (req, res) => this.videosController.generateVideoFromPrompt(req, res));
   }
}