import express from 'express';
import multer from 'multer';
import { KnowledgeDocumentsController } from '../../controllers/memory/KnowledgeDocumentsController.js';
import { DOCUMENT_MAX_BYTES } from '../../../../../domain/models/knowledge/KnowledgeDocument.js';
import { inject, injectable } from 'inversify';
import { EmbeddingsController } from '../../controllers/memory/EmbeddingsController.js';
import CoreTypes from '../../../../di/types.js';

@injectable()
export class EmbeddingsRouter {
  public router = express.Router();

  constructor(
    @inject(CoreTypes.EmbeddingsController) private readonly embeddingsController: EmbeddingsController,
    @inject(CoreTypes.KnowledgeDocumentsController) private readonly documentsController: KnowledgeDocumentsController,
  ) {
    this.initializeRoutes();
  }

  private initializeRoutes() {
    const upload = multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: DOCUMENT_MAX_BYTES, files: 1, fields: 2, fieldSize: 100, parts: 3 },
    }).single('file');

    this.router.get('/documents', this.documentsController.list);
    this.router.post(
      '/documents',
      (req, res, next) => {
        upload(req, res, (error) => {
          if (!error) {
            next();
            return;
          }

          const status = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
          res
            .status(status)
            .json({
              error: 'Upload one PDF, Markdown or text file up to 20 MiB.',
              code: 'document_upload_invalid',
            });
        });
      },
      this.documentsController.upload,
    );
    this.router.get('/documents/:id/content', this.documentsController.download);
    this.router.head('/documents/:id/content', this.documentsController.download);
    this.router.put('/documents/:id/project', this.documentsController.move);
    this.router.post('/documents/:id/retry', this.documentsController.retry);
    this.router.delete('/documents/:id', this.documentsController.remove);

    this.router.get('/imports', (req, res) => this.embeddingsController.listKnowledgeImports(req, res));
    this.router.delete('/imports/:id', this.documentsController.remove);
    this.router.post('/', (req, res) => this.embeddingsController.createAndStoreEmbedding(req, res));
    this.router.post('/search', (req, res) => this.embeddingsController.findSimilarEmbeddings(req, res));
  }
}
