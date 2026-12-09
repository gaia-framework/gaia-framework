import express from 'express';
import { ImagesController } from '../../../controllers/media/ImagesController.js';
import { inject, injectable, optional } from 'inversify';
import { ImageEditingController } from '../../../controllers/media/ImageEditingController.js';
import CoreTypes from '../../../../../di/types.js';

@injectable()
export class ImagesRouter {
  public router = express.Router();

  constructor(@inject(CoreTypes.ImageController) private readonly imageController: ImagesController,
    @inject(CoreTypes.ImageEditingController) @optional() private readonly editingController?: ImageEditingController) {
    this.initializeRoutes();
  }

  initializeRoutes() {
    this.router.post('/', (req, res) => this.imageController.generateImagesFromPrompt(req, res));
    this.router.post('/layer-documents', (req, res) => this.imageController.createLayerDocument(req, res));
    if (this.editingController) {
      this.router.get('/edits/capabilities', (req, res) => this.editingController!.capabilities(req, res));
      this.router.post('/edits/masks', (req, res) => this.editingController!.uploadMask(req, res));
      this.router.post('/edits', (req, res) => this.editingController!.edit(req, res));
    }
   }
}
