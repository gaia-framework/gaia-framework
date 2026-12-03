import { inject, injectable } from "inversify";
import express from 'express';
import { MediaController } from "../../../controllers/media/MediaController.js";
import CoreTypes from "../../../../../di/types.js";

@injectable()
export class MediaRouter {
  public router = express.Router();

  constructor(
    @inject(CoreTypes.MediaController) private readonly mediaController: MediaController,
  ) {
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.get('/', (req, res) => this.mediaController.listMedia(req, res));
    this.router.put('/:id/library', (req, res) => this.mediaController.listInLibrary(req, res));
    this.router.delete('/:id/library', (req, res) => this.mediaController.removeFromLibrary(req, res));
    this.router.get('/:id', (req, res) => this.mediaController.getMedia(req, res));
    this.router.get('/:id/download', (req, res) => this.mediaController.downloadImage(req, res));
    this.router.get('/:id/audio/download', (req, res) => this.mediaController.downloadAudio(req, res));
    this.router.delete('/:id', (req, res) => this.mediaController.deleteMedia(req, res));
  }
}
