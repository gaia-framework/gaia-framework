import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '@gaia-framework/config';
import { UPLOAD_PART_BYTES, videoUploadLimit } from '../../../../../../domain/models/media/VideoUpload.js';
import { inject, injectable, optional } from "inversify";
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
    @inject(CoreTypes.ConfigService) @optional() private readonly config?: ConfigService,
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
    this.router.post('/uploads', (req, res) => this.mediaController.uploadRecording(req, res, 'begin'));
    this.router.put('/uploads/:uploadId/parts/:index',
      express.raw({ type: 'application/octet-stream', limit: UPLOAD_PART_BYTES, inflate: false }),
      (req, res) => this.mediaController.uploadRecording(req, res, 'part'));
    this.router.post('/uploads/:uploadId/complete', (req, res) => this.mediaController.uploadRecording(req, res, 'complete'));
    this.router.post('/videos', async (req, res, next) => {
      const maximum = videoUploadLimit(this.config?.getOptionalNumber('objectStorage.maxVideoUploadBytes'));
      const directory = await mkdtemp(join(tmpdir(), 'gaia-video-upload-'));
      const upload = multer({
        dest: directory,
        defParamCharset: 'utf8',
        limits: { fileSize: maximum + 1, files: 1, fields: 0, parts: 2 },
      }).single('video');

      try {
        await new Promise<void>((resolve, reject) => upload(req, res, error => error ? reject(error) : resolve()));
        if (req.file && req.file.size > maximum) throw new multer.MulterError('LIMIT_FILE_SIZE');
        await this.mediaController.uploadVideo(req, res);
      } catch (error) {
        if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({ code: 'media_video_too_large', message: 'Video exceeds the configured upload limit.' });
        } else if (!res.headersSent) {
          res.status(400).json({ code: 'invalid_media_upload', message: 'Upload one MP4 file.' });
        } else next(error);
      } finally {
        await rm(directory, { force: true, recursive: true, maxRetries: 3 });
      }
    });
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
