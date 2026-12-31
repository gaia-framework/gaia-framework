import { inject, injectable } from "inversify";
import { EmbeddingAppService } from "../../../../../application/services/memory/EmbeddingAppService.js";
import CoreTypes from "../../../../di/types.js";
import { FindSimilarEmbeddingsRequestSchema } from "../../requests/embeddings/FindSimilarEmbeddingsRequestSchema.js";
import { CreateEmbeddingRequestSchema } from "../../requests/embeddings/CreateEmbeddingRequestSchema.js";
import { CreateEmbeddingDto } from "../../../../../application/dtos/embeddings/requests/CreateEmbeddingDto.js";
import { FindSimilarEmbeddingsDto } from "../../../../../application/dtos/embeddings/requests/FindSimilarEmbeddingsDto.js";
import { Response } from "express";
import { AuthenticatedRequest } from "../../../../../../shared/types/authTypes.js";
import { EmbeddingDto } from "../../../../../application/dtos/index.js";
import { SimilarEmbedding } from "../../../../../domain/models/embeddings/SimilarEmbedding.js";
import { EmbeddingFailure } from "../../../../../domain/models/embeddings/EmbeddingFailure.js";
import { KnowledgeImportIdSchema, KnowledgeImportQuerySchema } from "../../requests/embeddings/KnowledgeImportRequestSchemas.js";

function embeddingFailureStatus(error: EmbeddingFailure) {
  if (error.code === "embedding_rejected" || error.code === "embedding_configuration_error") return 400;
  if (error.code === "embedding_rate_limited") return 429;
  if (error.code === "embedding_timeout") return 504;
  if (error.code === "embedding_cancelled") return 408;
  return 503;
}

@injectable()
export class EmbeddingsController {
  constructor(
    @inject(CoreTypes.EmbeddingAppService) private readonly embeddingAppService: EmbeddingAppService,
  ) {
  }

  listKnowledgeImports = async (req: AuthenticatedRequest, res: Response) => {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized: Missing userId' });
      return;
    }

    const parsed = KnowledgeImportQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid knowledge list request.' });
      return;
    }

    try {
      const { offset, limit } = parsed.data;
      const page = await this.embeddingAppService.listKnowledgeImports(req.userId, offset, limit);
      res.status(200).json(page);
    } catch (error: unknown) {
      this.writeFailure(res, error);
    }
  };

  deleteKnowledgeImport = async (req: AuthenticatedRequest, res: Response) => {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized: Missing userId' });
      return;
    }

    const parsed = KnowledgeImportIdSchema.safeParse(req.params);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid knowledge import ID.' });
      return;
    }

    try {
      const deleted = await this.embeddingAppService.deleteKnowledgeImport(req.userId, parsed.data.id);
      if (!deleted) {
        res.status(404).json({ error: 'Knowledge import not found.' });
        return;
      }

      res.status(204).end();
    } catch (error: unknown) {
      this.writeFailure(res, error);
    }
  };

  createAndStoreEmbedding = async (req: AuthenticatedRequest, res: Response) => {
    const requestAbort = this.createRequestAbort(req, res);
    try {
      const userId = req.userId;
      if (!userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      const parseResult = CreateEmbeddingRequestSchema.safeParse(req.body);

      if (!parseResult.success) {
        res.status(400).json({ error: "Invalid embedding request.", code: "embedding_invalid_request" });
        return;
      }

      const { text, model, profile, dimension, sourceName } = parseResult.data as CreateEmbeddingDto;

      const savedEmbeddings: EmbeddingDto[] = await this.embeddingAppService.createAndStoreEmbedding(
        text, userId, model, profile, dimension, requestAbort.signal, sourceName,
      );

      if (requestAbort.signal.aborted || res.destroyed) return;

      res.status(201).json({ embeddings: savedEmbeddings });
    } catch (error: unknown) {
      this.writeFailure(res, error);
    } finally {
      requestAbort.dispose();
    }
  };

  findSimilarEmbeddings = async (req: AuthenticatedRequest, res: Response) => {
    const requestAbort = this.createRequestAbort(req, res);
    try {
      const userId = req.userId;
      if (!userId) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }
      
      const parseResult = FindSimilarEmbeddingsRequestSchema.safeParse(req.body);

      if (!parseResult.success) {
        res.status(400).json({ error: "Invalid embedding search request.", code: "embedding_invalid_request" });
        return;
      }

      const { query, k, model, profile, dimension } = parseResult.data as FindSimilarEmbeddingsDto;

      const similarEmbeddings: SimilarEmbedding[] = await this.embeddingAppService.findSimilarEmbeddings(query, k, userId, model, profile, dimension, requestAbort.signal);
      res.status(200).json(similarEmbeddings);
    } catch (error: unknown) {
      this.writeFailure(res, error);
    } finally {
      requestAbort.dispose();
    }
  };

  private createRequestAbort(req: AuthenticatedRequest, res: Response): { signal: AbortSignal; dispose: () => void } {
    const controller = new AbortController();
    const abort = () => controller.abort();
    const close = () => { if (!res.writableEnded) abort(); };
    req.once("aborted", abort);
    res.once("close", close);
    return {
      signal: controller.signal,
      dispose: () => {
        req.off("aborted", abort);
        res.off("close", close);
      },
    };
  }

  private writeFailure(res: Response, error: unknown): void {
    if (res.destroyed || res.writableEnded) return;

    if (!(error instanceof EmbeddingFailure)) {
      res.status(500).json({ error: "Embedding operation failed.", code: "embedding_failed" });
      return;
    }
    const status = embeddingFailureStatus(error);
    res.status(status).json({ error: error.message, code: error.code, retryable: error.retryable });
  }
}
