import { MoveProjectResourceSchema } from '../../requests/projects/ProjectRequestSchemas.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import type { Response } from 'express';
import { inject, injectable } from 'inversify';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { KnowledgeDocumentService } from '../../../../../application/services/knowledge/KnowledgeDocumentService.js';
import { DocumentFailure } from '../../../../../domain/models/knowledge/KnowledgeDocument.js';
import {
  KnowledgeImportIdSchema,
} from '../../requests/embeddings/KnowledgeImportRequestSchemas.js';
import { KnowledgeDocumentQuerySchema, KnowledgeDocumentUploadSchema } from '../../requests/embeddings/KnowledgeDocumentRequestSchemas.js';
import CoreTypes from '../../../../di/types.js';

@injectable()
export class KnowledgeDocumentsController {
  constructor(
    @inject(CoreTypes.KnowledgeDocumentService) private readonly documents: KnowledgeDocumentService,
  ) {}

  upload = (req: AuthenticatedRequest, res: Response) =>
    this.handle(req, res, async (userId) => {
      const body = KnowledgeDocumentUploadSchema.safeParse(req.body);
      if (!body.success || !req.file)
        throw new DocumentFailure(
          'document_upload_invalid',
          'Upload one file and an optional UUID requestId.',
        );

      const requestAbort = this.createRequestAbort(req, res);

      try {
        const id = await this.documents.upload(
          userId,
          req.file.originalname,
          req.file.buffer,
          body.data.requestId,
          requestAbort.signal,
          body.data.projectId,
        );

        if (!requestAbort.signal.aborted && !res.destroyed) res.status(202).json({ id });
      } finally {
        requestAbort.dispose();
        delete req.file;
      }
    });

  list = (req: AuthenticatedRequest, res: Response) =>
    this.handle(req, res, async (userId) => {
      const query = KnowledgeDocumentQuerySchema.safeParse(req.query);
      if (!query.success) throw new DocumentFailure('document_query_invalid', 'Invalid pagination.');

      res.json(await this.documents.list(userId, query.data.offset, query.data.limit, query.data.projectId));
    });

  move = (req: AuthenticatedRequest, res: Response) =>
    this.handle(req, res, async userId => {
      const body = MoveProjectResourceSchema.safeParse(req.body);
      if (!body.success) throw new DocumentFailure('document_move_invalid', 'Choose a project or personal Knowledge.');

      await this.documents.move(userId, this.id(req), body.data.projectId);
      res.status(204).end();
    });

  retry = (req: AuthenticatedRequest, res: Response) =>
    this.handle(req, res, async (userId) => {
      await this.documents.retry(userId, this.id(req));
      res.status(202).json({ id: this.id(req) });
    });

  remove = (req: AuthenticatedRequest, res: Response) =>
    this.handle(req, res, async (userId) => {
      if (!(await this.documents.delete(userId, this.id(req))))
        throw new DocumentFailure('document_not_found', 'Document not found.', 404);
      res.status(204).end();
    });

  download = (req: AuthenticatedRequest, res: Response) =>
    this.handle(req, res, async (userId) => {
      const requestAbort = this.createRequestAbort(req, res);
      try {
        const { document, bytes } = await this.documents.download(userId, this.id(req), requestAbort.signal);
        if (requestAbort.signal.aborted || res.destroyed) return;

        const filename = encodeURIComponent(document.sourceName).replace(
          /[!'()*]/g,
          (character) => `%${character.codePointAt(0)!.toString(16).toUpperCase()}`,
        );

        res.setHeader('Content-Type', document.contentType);
        res.setHeader('Content-Length', bytes.length);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="document.${document.sourceName.split('.').pop()!.toLowerCase()}"; filename*=UTF-8''${filename}`,
        );
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.send(bytes);
      } finally {
        requestAbort.dispose();
      }
    });

  private createRequestAbort(req: AuthenticatedRequest, res: Response): { signal: AbortSignal; dispose: () => void } {
    const controller = new AbortController();
    const abort = () => controller.abort();
    const close = () => {
      if (!res.writableEnded) abort();
    };
    req.once('aborted', abort);
    res.once('close', close);
    if (req.aborted || res.destroyed) controller.abort();

    return {
      signal: controller.signal,
      dispose: () => {
        req.off('aborted', abort);
        res.off('close', close);
      },
    };
  }

  private id(req: AuthenticatedRequest): string {
    const params = KnowledgeImportIdSchema.safeParse(req.params);
    if (!params.success) throw new DocumentFailure('document_id_invalid', 'Invalid document ID.');
    return params.data.id;
  }

  private async handle(
    req: AuthenticatedRequest,
    res: Response,
    action: (userId: string) => Promise<void>,
  ): Promise<void> {
    if (!req.userId) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    try {
      await action(req.userId);
    } catch (error) {
      if (res.destroyed || res.headersSent) return;

      if (error instanceof AppError) { res.status(error.statusCode).json({ error: error.message }); return; }

      const failure =
        error instanceof DocumentFailure
          ? error
          : new DocumentFailure('document_failed', 'Document operation failed.', 500);
      res.status(failure.status).json({ error: failure.message, code: failure.code });
    }
  }
}
