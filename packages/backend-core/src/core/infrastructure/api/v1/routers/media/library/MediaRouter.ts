import { inject, injectable } from "inversify";
import express from 'express';
import multer from 'multer';
import { MAX_LIBRARY_IMAGE_BYTES } from "../../../../../../application/services/media/MediaAppService.js";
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
    const upload = multer({
      defParamCharset: 'utf8',
      storage: multer.memoryStorage(),
      limits: { fileSize: MAX_LIBRARY_IMAGE_BYTES + 1, files: 1, fields: 0, parts: 2 },
    }).single('image');

    this.router.get('/', (req, res) => this.mediaController.listMedia(req, res));
    this.router.post('/images', (req, res, next) => {
      upload(req, res, error => {
        if (!error) return next();
        if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({ code: 'media_image_too_large', message: 'Images must be 20 MB or smaller.' });
          return;
        }
        res.status(400).json({ code: 'invalid_media_upload', message: 'Upload one image file.' });
      });
    }, (req, res) => this.mediaController.uploadImage(req, res));
    this.router.put('/:id/library', (req, res) => this.mediaController.listInLibrary(req, res));
    this.router.delete('/:id/library', (req, res) => this.mediaController.removeFromLibrary(req, res));
    this.router.get('/:id', (req, res) => this.mediaController.getMedia(req, res));
    this.router.get('/:id/download', (req, res) => this.mediaController.downloadImage(req, res));
    this.router.get('/:id/audio/download', (req, res) => this.mediaController.downloadAudio(req, res));
    this.router.delete('/:id', (req, res) => this.mediaController.deleteMedia(req, res));
  }
}
